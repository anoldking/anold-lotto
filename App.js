import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  SafeAreaView,
  Platform,
  Modal,
  Alert,
  TextInput,
  Linking,
  ImageBackground,
  ScrollView,
  Dimensions,
  ActivityIndicator,
  AppState,
  Share,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system';

// -----------------------------------------------------------------
// 1. 로컬 내장 에셋(Offline First) 및 CDN 엔드포인트 설정
// -----------------------------------------------------------------
import LOCAL_HISTORY_DATA from './assets/history.min.json';
import LOCAL_LATEST_DATA from './assets/latest.json';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

const POPUP_WIDTH = Math.min(SCREEN_WIDTH * 0.96, 420);
const BALL_GAP = 6;
const BALL_SIZE = Math.floor((POPUP_WIDTH - 28 - BALL_GAP * 6) / 7);

const GITHUB_USERNAME = 'anoldking';
const REPO_NAME = 'anold-lotto';

const PRIMARY_CDN_LATEST = `https://raw.githubusercontent.com/${GITHUB_USERNAME}/${REPO_NAME}/main/data/latest.json`;
const PRIMARY_CDN_HISTORY = `https://raw.githubusercontent.com/${GITHUB_USERNAME}/${REPO_NAME}/main/data/history.min.json`;
// [변경] 동행복권 사이트 개편(2025~26년)으로 예전 주소는 더 이상 데이터를 주지 않음 → 새 주소를 우선 사용
const OFFICIAL_API_NEW = 'https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do';
const SECONDARY_OFFICIAL_API = 'https://www.dhlottery.co.kr/common.do?method=getLottoNumber'; // 예전 주소(마지막 예비용)
const OFFICIAL_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  Referer: 'https://www.dhlottery.co.kr/lt645/result',
};
const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000; // 앱이 켜져 있는 동안 10분마다 새 회차 확인

const calculateCurrentLatestRound = () => {
  const firstDrawDate = new Date('2002-12-07T21:15:00+09:00');
  const now = new Date();
  const diffMs = now.getTime() - firstDrawDate.getTime();
  if (diffMs < 0) return 1;
  return 1 + Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000));
};

const INITIAL_LATEST_ROUND = Math.max(
  LOCAL_LATEST_DATA?.drwNo || 1248,
  calculateCurrentLatestRound()
);

const STORAGE_KEY = '@my_saved_lotto_sets';
const PREFS_STORAGE_KEY = '@lotto_number_prefs_v1'; // 제외수·고정수 저장
const SAVED_VIEW_MODE_KEY = '@lotto_saved_view_mode'; // 보관함 보기 방식
const BACKUP_APP_ID = 'anold-lotto-backup';
const MAX_FIXED_NUMBERS = 5;
const CACHE_STORAGE_KEY = '@lotto_cache_v4_official';

const calculateDrwDate = (drwNo) => {
  const baseDate = new Date('2002-12-07T00:00:00');
  const targetDate = new Date(baseDate.getTime() + (drwNo - 1) * 7 * 24 * 60 * 60 * 1000);
  const y = targetDate.getFullYear();
  const m = String(targetDate.getMonth() + 1).padStart(2, '0');
  const d = String(targetDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const getBallColor = (number) => {
  if (number <= 10) return '#f59e0b';
  if (number <= 20) return '#0284c7';
  if (number <= 30) return '#dc2626';
  if (number <= 40) return '#64748b';
  return '#22c55e';
};

const PRIME_SET_WITH_ONE = new Set([1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43]);
const TWIN_NUMBERS = new Set([11, 22, 33, 44]);

// [고정수] fixedNumbers는 항상 포함하고 나머지 자리만 무작위로 채움
const generateBasicLottoSet = (excludedNumbers = [], fixedNumbers = []) => {
  const fixed = fixedNumbers.filter((n) => !excludedNumbers.includes(n)).slice(0, MAX_FIXED_NUMBERS);
  const pool = Array.from({ length: 45 }, (_, i) => i + 1).filter(
    (n) => !excludedNumbers.includes(n) && !fixed.includes(n)
  );
  if (pool.length < 6 - fixed.length) return [];

  const selected = new Set(fixed);
  while (selected.size < 6 && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    selected.add(pool[idx]);
    pool.splice(idx, 1);
  }
  return Array.from(selected).sort((a, b) => a - b);
};

const calculateACValue = (sorted) => {
  const diffs = new Set();
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      diffs.add(sorted[j] - sorted[i]);
    }
  }
  return diffs.size - (sorted.length - 1);
};

const getPaperDeadPattern = (numbers) => {
  const rowCounts = [0, 0, 0, 0, 0, 0, 0];
  const colCounts = [0, 0, 0, 0, 0, 0, 0];

  numbers.forEach((n) => {
    const rIdx = Math.floor((n - 1) / 7);
    const cIdx = (n - 1) % 7;
    if (rIdx < 7) rowCounts[rIdx]++;
    if (cIdx < 7) colCounts[cIdx]++;
  });

  const deadRows = rowCounts.filter((cnt) => cnt === 0).length;
  const deadCols = colCounts.filter((cnt) => cnt === 0).length;

  return { deadRows, deadCols, rowCounts, colCounts };
};

const isEssentialValid = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const minNum = sorted[0];
  const maxNum = sorted[5];

  if (minNum > 15 || maxNum < 30) return false;
  const range = maxNum - minNum;
  if (range < 25 || range > 44) return false;

  const sum = sorted.reduce((acc, cur) => acc + cur, 0);
  if (sum < 100 || sum > 180) return false;

  const oddCount = sorted.filter((n) => n % 2 !== 0).length;
  if (oddCount < 2 || oddCount > 4) return false;

  const lowCount = sorted.filter((n) => n <= 22).length;
  if (lowCount < 2 || lowCount > 4) return false;

  const ac = calculateACValue(sorted);
  if (ac < 7 || ac > 10) return false;

  return true;
};

// -----------------------------------------------------------------
// [신규] 인기 패턴 검사: 많은 사람이 고르는 조합은 1등 당첨금을 여러 명이 나눠 가질 위험이 큼
// (당첨 확률은 같지만, 당첨됐을 때 받는 돈을 지키는 통계적으로 근거 있는 방법)
// -----------------------------------------------------------------
const getPopularPatternReason = (numbers, pastComboSet = null, pastFiveSet = null) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  if (sorted.length !== 6) return null;
  // [신규] 4개 이상 이어진 번호 (2~3개 연속은 실제 당첨번호에도 흔해서 허용)
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    run = sorted[i] - sorted[i - 1] === 1 ? run + 1 : 1;
    if (run >= 4) return '4개 이상 연속번호';
  }
  if (sorted[5] <= 31) return '생일·기념일 숫자(1~31)만 사용';
  const step = sorted[1] - sorted[0];
  if (sorted.every((n, i) => i === 0 || n - sorted[i - 1] === step)) return `일정 간격(${step}씩) 수열`;
  if (sorted.every((n) => n % 7 === 0)) return '7의 배수만 사용';
  const { rowCounts, colCounts } = getPaperDeadPattern(sorted);
  if (rowCounts.some((c) => c >= 4)) return '용지 가로줄 한 줄에 4개 이상';
  if (colCounts.some((c) => c >= 4)) return '용지 세로줄 한 줄에 4개 이상';
  const diagA = sorted.filter((n) => (n - 1) % 8 === 0).length; // 1, 9, 17, 25, 33, 41 (↘ 대각선)
  const diagB = sorted.filter((n) => n >= 7 && n <= 43 && (n - 7) % 6 === 0).length; // 7, 13, 19, 25, 31, 37, 43 (↙ 대각선)
  if (diagA >= 4 || diagB >= 4) return '용지 대각선에 4개 이상';
  if (pastComboSet && pastComboSet.has(sorted.join('-'))) return '과거 1등 번호와 똑같은 조합';
  // [신규] 과거 당첨번호와 5개가 같은 조합 (과거 2·3등에 해당하는 조합)
  if (pastFiveSet) {
    for (let skip = 0; skip < 6; skip++) {
      const key = sorted.filter((_, i) => i !== skip).join('-');
      if (pastFiveSet.has(key)) return '과거 당첨번호와 5개 일치 (과거 2·3등 조합)';
    }
  }
  return null;
};

// [신규] 과거 당첨 조합 목록 만들기 (maxRound 회차까지)
const buildPastComboSets = (cache, maxRound = Infinity) => {
  const pastComboSet = new Set();
  const pastFiveSet = new Set();
  Object.values(cache || {}).forEach((d) => {
    if (!d || d.isPending || !Array.isArray(d.numbers) || d.numbers.length !== 6) return;
    if (Number(d.drwNo) > maxRound) return;
    const sorted = [...d.numbers].sort((a, b) => a - b);
    pastComboSet.add(sorted.join('-'));
    for (let skip = 0; skip < 6; skip++) {
      pastFiveSet.add(sorted.filter((_, i) => i !== skip).join('-'));
    }
  });
  return { pastComboSet, pastFiveSet };
};

// [신규] 같은 조합이 두 번 나오지 않게 서로 다른 게임만 모으기
//        blockedKeys: 이미 보관함에 같은 회차용으로 저장된 조합 (중복 구매 방지)
const makeUniqueGames = (count, generateOne, blockedKeys = new Set()) => {
  const result = [];
  const seen = new Set(blockedKeys);
  for (let attempt = 0; attempt < count * 300 && result.length < count; attempt++) {
    const game = generateOne();
    if (!Array.isArray(game) || game.length !== 6) continue;
    const key = [...game].sort((a, b) => a - b).join('-');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push([...game].sort((a, b) => a - b));
  }
  return result;
};

// [신규] 지금 사면 몇 회차 복권이 되는지 계산
//        로또 판매는 매주 토요일 저녁 8시에 마감 → 마감이 지났으면 다음 회차
const SALES_CUTOFF_BASE = new Date('2002-12-07T20:00:00+09:00');
const calculateOnSaleRound = () => {
  const diffMs = Date.now() - SALES_CUTOFF_BASE.getTime();
  if (diffMs < 0) return 1;
  return Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000)) + 2;
};

// [신규] 추천 필터: 인기 패턴만 피하고 나머지는 완전 무작위
const generateRecommendedSet = (excluded, fixed, pastSets) => {
  for (let attempt = 0; attempt < 5000; attempt++) {
    const candidate = generateBasicLottoSet(excluded, fixed);
    if (candidate.length < 6) return [];
    if (!getPopularPatternReason(candidate, pastSets?.pastComboSet, pastSets?.pastFiveSet)) return candidate;
  }
  return generateBasicLottoSet(excluded, fixed); // 고정수 때문에 피할 수 없는 경우
};

// [고급 필터 1] 끝수 다양성(4~6개) 및 이웃수(1~3개) 포함 12대 정밀 검증기
const isStrictStatisticallyValid = (numbers, dynamicContext) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const minNum = sorted[0];
  const maxNum = sorted[5];

  if (minNum > 15 || maxNum < 30) return false;
  const range = maxNum - minNum;
  if (range < 25 || range > 44) return false;

  let maxAdjacentDiff = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const diff = sorted[i + 1] - sorted[i];
    if (diff > maxAdjacentDiff) maxAdjacentDiff = diff;
  }
  if (maxAdjacentDiff < 6 || maxAdjacentDiff > 25) return false;

  const sum = sorted.reduce((acc, cur) => acc + cur, 0);
  if (sum < 100 || sum > 180) return false;

  const oddCount = sorted.filter((n) => n % 2 !== 0).length;
  if (oddCount < 2 || oddCount > 4) return false;

  const lowCount = sorted.filter((n) => n <= 22).length;
  if (lowCount < 2 || lowCount > 4) return false;

  const ac = calculateACValue(sorted);
  if (ac < 7 || ac > 10) return false;

  const primeCount = sorted.filter((n) => PRIME_SET_WITH_ONE.has(n)).length;
  if (primeCount < 1 || primeCount > 3) return false;

  const mult3Count = sorted.filter((n) => n % 3 === 0).length;
  if (mult3Count < 1 || mult3Count > 3) return false;

  const mult5Count = sorted.filter((n) => n % 5 === 0).length;
  if (mult5Count >= 3) return false;

  const twinCount = sorted.filter((n) => TWIN_NUMBERS.has(n)).length;
  if (twinCount >= 2) return false;

  const distinctEnds = new Set(sorted.map((n) => n % 10)).size;
  if (distinctEnds < 4) return false;

  const lastDigitCounts = {};
  for (const n of sorted) {
    const d = n % 10;
    lastDigitCounts[d] = (lastDigitCounts[d] || 0) + 1;
    if (lastDigitCounts[d] >= 3) return false;
  }

  let consecutivePairs = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (sorted[i + 1] - sorted[i] === 1) {
      if (i < sorted.length - 2 && sorted[i + 2] - sorted[i + 1] === 1) {
        return false;
      }
      consecutivePairs++;
      i++;
    }
  }
  if (consecutivePairs > 1) return false;

  const sectionCounts = [0, 0, 0, 0, 0];
  sorted.forEach((n) => {
    if (n <= 9) sectionCounts[0]++;
    else if (n <= 19) sectionCounts[1]++;
    else if (n <= 29) sectionCounts[2]++;
    else if (n <= 39) sectionCounts[3]++;
    else sectionCounts[4]++;
  });
  const deadSections = sectionCounts.filter((cnt) => cnt === 0).length;
  if (deadSections < 1 || deadSections > 2) return false;

  const { deadRows, deadCols } = getPaperDeadPattern(sorted);
  if (deadRows < 2 || deadRows > 4) return false;
  if (deadCols < 2 || deadCols > 4) return false;

  // [신규] 인기 패턴(당첨금 나눠 가질 위험이 큰 조합) 회피
  if (getPopularPatternReason(sorted, dynamicContext?.pastComboSet, dynamicContext?.pastFiveSet)) return false;

  if (dynamicContext) {
    const { round1Numbers, doubleCarryOver, neighborSet } = dynamicContext;

    if (round1Numbers && round1Numbers.length > 0) {
      const carryCount = sorted.filter((n) => round1Numbers.includes(n)).length;
      if (carryCount >= 2) return false;
    }

    if (doubleCarryOver && doubleCarryOver.length > 0) {
      if (sorted.some((n) => doubleCarryOver.includes(n))) return false;
    }

    if (neighborSet && neighborSet.size > 0) {
      const neighborCount = sorted.filter((n) => neighborSet.has(n)).length;
      if (neighborCount < 1 || neighborCount > 3) return false;
    }
  }

  return true;
};

const GAME_LABELS = ['A', 'B', 'C', 'D', 'E'];

const formatNowForSave = () => {
  const now = new Date();
  return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(
    2,
    '0'
  )} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
};

// 백업 파일에서 읽어온 보관함 데이터가 올바른지 검사하고 정리
const sanitizeSavedSets = (list) => {
  if (!Array.isArray(list)) return [];
  return list
    .map((item, idx) => {
      if (!item || !Array.isArray(item.games)) return null;
      const games = item.games
        .map((g) => (Array.isArray(g) ? g.map(Number) : []))
        .filter((g) => g.length === 6 && g.every((n) => Number.isInteger(n) && n >= 1 && n <= 45) && new Set(g).size === 6)
        .map((g) => [...g].sort((a, b) => a - b));
      if (games.length === 0) return null;
      const targetRound = Number(item.targetRound);
      return {
        id: String(item.id || `${Date.now()}_${idx}`),
        date: String(item.date || '날짜 없음'),
        games,
        ...(Number.isInteger(targetRound) && targetRound > 0 ? { targetRound } : {}),
      };
    })
    .filter(Boolean);
};

const sanitizeNumberList = (list, max = 45) =>
  Array.isArray(list)
    ? Array.from(new Set(list.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 45)))
        .sort((a, b) => a - b)
        .slice(0, max)
    : [];
// 아직 불러오지 못한 회차를 화면에 '?'로 표시하기 위한 자리표시
const PENDING_BALL_SLOTS = [0, 0, 0, 0, 0, 0];

// -----------------------------------------------------------------
// [개선] 10대 제외수 알고리즘 (특정 기준 회차까지의 데이터만 사용 → 과거 검증에도 재사용)
// -----------------------------------------------------------------
const ALL_NUMBERS = Array.from({ length: 45 }, (_, i) => i + 1);

const getRoundFromCache = (cache, round) => {
  const d = cache[round];
  return d && !d.isPending && Array.isArray(d.numbers) && d.numbers.length === 6 ? d : null;
};

// 정밀 필터와 같은 구간 기준: 1~9 / 10~19 / 20~29 / 30~39 / 40~45
const getSectionIndex = (n) => (n <= 9 ? 0 : n <= 19 ? 1 : n <= 29 ? 2 : n <= 39 ? 3 : 4);

const EXCLUSION_ALGOS = [
  { key: 'algo1_LongCold', label: '① 장기 미출현' },
  { key: 'algo2_ShortCold', label: '② 단기 미출현' },
  { key: 'algo3_LowFreq', label: '③ 저출현 빈도' },
  { key: 'algo4_Overheated', label: '④ 과다 출현수' },
  { key: 'algo5_Neighbor', label: '⑤ 직전 이웃수' },
  { key: 'algo6_Trend', label: '⑥ 최근 연속추세' },
  { key: 'algo7_SameEnd', label: '⑦ 끝수 과밀 편중' },
  { key: 'algo8_Section', label: '⑧ 구간 과밀 편중' },
  { key: 'algo9_LastDraw', label: '⑨ 직전 회차 전체' },
  { key: 'algo10_TopScores', label: '⑩ 종합 점수 상위' },
];

const computeExclusionAnalytics = (cache, baseRound) => {
  const round0 = getRoundFromCache(cache, baseRound)?.numbers || [];
  const round1 = baseRound > 1 ? getRoundFromCache(cache, baseRound - 1)?.numbers || [] : [];

  const counts5 = {};
  const counts10 = {};
  const counts30 = {};
  const absenceWeeks = {};
  ALL_NUMBERS.forEach((n) => {
    counts5[n] = 0;
    counts10[n] = 0;
    counts30[n] = 0;
  });

  // [수정] 최근 30회(기준 회차 포함)만 집계
  for (let r = baseRound; r >= Math.max(1, baseRound - 29); r--) {
    const d = getRoundFromCache(cache, r);
    if (!d) continue;
    const diff = baseRound - r;
    d.numbers.forEach((n) => {
      if (diff < 5) counts5[n]++;
      if (diff < 10) counts10[n]++;
      counts30[n]++;
    });
  }

  ALL_NUMBERS.forEach((n) => {
    let gap = 0;
    for (let r = baseRound; r >= 1; r--) {
      const d = getRoundFromCache(cache, r);
      if (d && d.numbers.includes(n)) break;
      gap++;
    }
    absenceWeeks[n] = gap;
  });

  const algo1_LongCold = ALL_NUMBERS.filter((n) => absenceWeeks[n] >= 30);
  const algo2_ShortCold = ALL_NUMBERS.filter((n) => counts10[n] === 0);
  const algo3_LowFreq = ALL_NUMBERS.filter((n) => counts30[n] <= 1);
  const algo4_Overheated = ALL_NUMBERS.filter((n) => counts5[n] >= 3 || counts10[n] >= 4);
  // [수정] 예전 ⑤는 ⑨(직전 회차)와 똑같은 번호를 뽑던 버그 → '직전 번호 ±1(이웃수)'로 교체
  const algo5_Neighbor = ALL_NUMBERS.filter(
    (n) => !round0.includes(n) && (round0.includes(n - 1) || round0.includes(n + 1))
  );
  const algo6_Trend = round0.filter((n) => round1.includes(n));

  const digitCounts = {};
  round0.forEach((n) => {
    const d = n % 10;
    digitCounts[d] = (digitCounts[d] || 0) + 1;
  });
  const algo7_SameEnd = ALL_NUMBERS.filter((n) => digitCounts[n % 10] >= 2 && !round0.includes(n));

  const secCounts = [0, 0, 0, 0, 0];
  round0.forEach((n) => secCounts[getSectionIndex(n)]++);
  const algo8_Section = ALL_NUMBERS.filter((n) => secCounts[getSectionIndex(n)] >= 3);

  const algo9_LastDraw = [...round0].sort((a, b) => a - b);

  // [수정] 미출현 계열(①②③)은 같은 이유로 3번 점수를 받던 문제 → 가장 높은 점수 1개만 반영
  const scores = {};
  ALL_NUMBERS.forEach((n) => {
    scores[n] = Math.max(
      algo1_LongCold.includes(n) ? 3 : 0,
      algo2_ShortCold.includes(n) ? 2 : 0,
      algo3_LowFreq.includes(n) ? 2 : 0
    );
  });
  algo4_Overheated.forEach((n) => (scores[n] += 4));
  algo5_Neighbor.forEach((n) => (scores[n] += 1));
  algo6_Trend.forEach((n) => (scores[n] += 5));
  algo7_SameEnd.forEach((n) => (scores[n] += 3));
  algo8_Section.forEach((n) => (scores[n] += 2));

  // [수정] 0점 번호는 넣지 않음 (예전엔 작은 번호 1, 2, 3…이 이유 없이 채워졌음)
  //        점수가 같으면 미출현 기간이 긴 번호 → 번호 순
  const algo10_TopScores = ALL_NUMBERS.filter((n) => scores[n] > 0)
    .sort((a, b) => scores[b] - scores[a] || absenceWeeks[b] - absenceWeeks[a] || a - b)
    .slice(0, 12)
    .sort((a, b) => a - b);

  return {
    algo1_LongCold,
    algo2_ShortCold,
    algo3_LowFreq,
    algo4_Overheated,
    algo5_Neighbor,
    algo6_Trend,
    algo7_SameEnd,
    algo8_Section,
    algo9_LastDraw,
    algo10_TopScores,
  };
};

// [수정] 2수 궁합 랭킹을 '어느 회차까지의 기록으로' 계산할지 정할 수 있게 분리
//        (당첨번호 분석은 그 회차 직전까지만, 저장번호 분석은 최신 회차까지)
const buildPairsRankingMap = (cache, maxRound) => {
  const pairCounts = {};
  for (let i = 1; i <= 45; i++) {
    for (let j = i + 1; j <= 45; j++) {
      pairCounts[`${i}-${j}`] = { n1: i, n2: j, count: 0 };
    }
  }

  for (let r = 1; r <= maxRound; r++) {
    const rData = getRoundFromCache(cache || {}, r);
    if (!rData) continue;
    const nums = rData.numbers;
    for (let i = 0; i < nums.length; i++) {
      for (let j = i + 1; j < nums.length; j++) {
        const key = `${Math.min(nums[i], nums[j])}-${Math.max(nums[i], nums[j])}`;
        if (pairCounts[key]) pairCounts[key].count++;
      }
    }
  }

  const sortedAll = Object.values(pairCounts).sort((a, b) => b.count - a.count);
  const rankMap = {};
  sortedAll.forEach((item, idx) => {
    rankMap[`${item.n1}-${item.n2}`] = {
      rank: idx + 1,
      count: item.count,
      percentile: (((idx + 1) / 990) * 100).toFixed(1),
    };
  });
  return rankMap;
};

const combination = (n, k) => {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
};

// [신규] 효과 검증: 과거 각 회차마다 '그 직전까지의 데이터'로 제외수를 뽑고,
//        실제 당첨번호가 제외수에 몇 개 걸렸는지 무작위 기대값과 비교
const runExclusionBacktest = (cache, latestRound, testCount) => {
  const total = combination(45, 6);
  const results = {};
  EXCLUSION_ALGOS.forEach(({ key }) => {
    results[key] = { rounds: 0, totalExcluded: 0, actualHits: 0, expectedHits: 0, cleanActual: 0, cleanExpected: 0 };
  });

  let tested = 0;
  let firstRound = null;
  for (let t = latestRound; t > latestRound - testCount && t > 31; t--) {
    const win = getRoundFromCache(cache, t);
    if (!win || !getRoundFromCache(cache, t - 1)) continue;
    const analytics = computeExclusionAnalytics(cache, t - 1);
    tested++;
    firstRound = t;
    EXCLUSION_ALGOS.forEach(({ key }) => {
      const excluded = analytics[key];
      const k = excluded.length;
      const hits = win.numbers.filter((n) => excluded.includes(n)).length;
      const R = results[key];
      R.rounds++;
      R.totalExcluded += k;
      R.actualHits += hits;
      R.expectedHits += (6 * k) / 45;
      if (hits === 0) R.cleanActual++;
      R.cleanExpected += combination(45 - k, 6) / total;
    });
  }
  return { tested, firstRound, lastRound: latestRound, results };
};

const parseLottoQrUrl = (url) => {
  try {
    const vIndex = url.indexOf('?v=') !== -1 ? url.indexOf('?v=') + 3 : (url.indexOf('&v=') !== -1 ? url.indexOf('&v=') + 3 : -1);
    if (vIndex === -1) return null;

    const vParam = url.substring(vIndex).split('&')[0];
    const roundMatch = vParam.match(/^(\d{1,5})/);
    if (!roundMatch) return null;

    const round = parseInt(roundMatch[1], 10);
    const body = vParam.substring(roundMatch[1].length);

    const rawGames = body.split(/[a-zA-Z]+/).filter((str) => str.length >= 12);

    const parsedGames = rawGames.map((gameStr) => {
      const numbers = [];
      const chunk = gameStr.slice(0, 12);
      for (let i = 0; i < 12; i += 2) {
        const num = parseInt(chunk.substring(i, i + 2), 10);
        if (num >= 1 && num <= 45) {
          numbers.push(num);
        }
      }
      return numbers.sort((a, b) => a - b);
    }).filter((g) => g.length === 6);

    if (parsedGames.length === 0) return null;

    return { round, games: parsedGames };
  } catch (err) {
    console.error('QR 파싱 실패:', err);
    return null;
  }
};

// -----------------------------------------------------------------
// 2. 당첨번호 수신 모듈 (GitHub CDN → 동행복권 새 주소 → 예전 주소 순서)
// -----------------------------------------------------------------
const fetchWithTimeout = async (url, options = {}, ms = 8000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const safeJson = async (response) => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    return null; // 차단 페이지(HTML) 등 JSON이 아닌 응답
  }
};

const formatYmd = (value) => {
  const digits = String(value || '').replace(/[^0-9]/g, '');
  if (digits.length !== 8) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
};

const isValidBall = (n) => Number.isInteger(n) && n >= 1 && n <= 45;

// 동행복권 새 주소 응답 1건 → 앱 내부 형식으로 변환
const normalizeOfficialNewItem = (item) => {
  if (!item) return null;
  const drwNo = Number(item.ltEpsd);
  const numbers = [item.tm1WnNo, item.tm2WnNo, item.tm3WnNo, item.tm4WnNo, item.tm5WnNo, item.tm6WnNo].map(Number);
  const bnusNo = Number(item.bnsWnNo);
  if (!drwNo || !numbers.every(isValidBall) || !isValidBall(bnusNo)) return null;
  return {
    drwNo,
    drwNoDate: formatYmd(item.ltRflYmd) || calculateDrwDate(drwNo),
    numbers: numbers.sort((a, b) => a - b),
    bnusNo,
  };
};

// 예전 형식(latest.json / 예전 주소) → 앱 내부 형식으로 변환
const normalizeLegacyItem = (data) => {
  if (!data || data.returnValue !== 'success') return null;
  const numbers = [data.drwtNo1, data.drwtNo2, data.drwtNo3, data.drwtNo4, data.drwtNo5, data.drwtNo6].map(Number);
  const bnusNo = Number(data.bnusNo);
  if (!numbers.every(isValidBall) || !isValidBall(bnusNo)) return null;
  return {
    drwNo: Number(data.drwNo),
    drwNoDate: data.drwNoDate || calculateDrwDate(Number(data.drwNo)),
    numbers: numbers.sort((a, b) => a - b),
    bnusNo,
  };
};

// 동행복권 새 주소 조회 (param: 회차 숫자 또는 'all')
const fetchOfficialNewList = async (param, log = null) => {
  try {
    const res = await fetchWithTimeout(
      `${OFFICIAL_API_NEW}?srchLtEpsd=${param}&_=${Date.now()}`,
      { headers: OFFICIAL_HEADERS },
      param === 'all' ? 25000 : 8000
    );
    if (!res.ok) {
      log && log.push(`동행복권: 접속 실패 (코드 ${res.status})`);
      return [];
    }
    const json = await safeJson(res);
    if (!json) {
      log && log.push('동행복권: 데이터 대신 다른 페이지가 옴 (접속 차단 가능성)');
      return [];
    }
    const list = json?.data?.list || json?.list || [];
    const parsed = Array.isArray(list) ? list.map(normalizeOfficialNewItem).filter(Boolean) : [];
    if (parsed.length === 0) log && log.push('동행복권: 아직 발표 전 (빈 결과)');
    return parsed;
  } catch (e) {
    log && log.push(`동행복권: 연결 안 됨 (${e?.name === 'AbortError' ? '시간 초과' : e?.message || '오류'})`);
    console.log('[동행복권 새 주소 조회 실패]', param, e?.message);
    return [];
  }
};

const fetchLottoRoundWithFallback = async (drwNo, log = null) => {
  const target = Number(drwNo);

  // 1차: GitHub CDN의 latest.json (요청한 회차와 정확히 같을 때만 사용)
  try {
    const resPrimary = await fetchWithTimeout(`${PRIMARY_CDN_LATEST}?t=${Date.now()}`);
    if (resPrimary.ok) {
      const parsed = normalizeLegacyItem(await safeJson(resPrimary));
      if (parsed && parsed.drwNo === target) return parsed;
      log && log.push(`GitHub: 파일은 있지만 ${parsed ? `제${parsed.drwNo}회까지만 있음` : '형식이 다름'}`);
    } else {
      log && log.push(`GitHub: 파일 없음 (코드 ${resPrimary.status})`);
    }
  } catch (e) {
    log && log.push('GitHub: 연결 안 됨');
    console.log('[1차 CDN 조회 실패]', e?.message);
  }

  // 2차: 동행복권 새 주소
  const list = await fetchOfficialNewList(target, log);
  const found = list.find((item) => item.drwNo === target);
  if (found) return found;

  // 3차: 동행복권 예전 주소 (혹시 다시 열릴 경우 대비)
  try {
    const res = await fetchWithTimeout(`${SECONDARY_OFFICIAL_API}&drwNo=${target}`, { headers: OFFICIAL_HEADERS });
    if (res.ok) {
      const parsed = normalizeLegacyItem(await safeJson(res));
      if (parsed && parsed.drwNo === target) return parsed;
    }
  } catch (e) {
    console.log('[예전 주소 조회 실패]', target, e?.message);
  }

  return null;
};

export default function App() {
  const gameLabels = GAME_LABELS;
  const allNumbers = useMemo(() => Array.from({ length: 45 }, (_, i) => i + 1), []);

  const [latestRound, setLatestRound] = useState(INITIAL_LATEST_ROUND);
  const [lottoCache, setLottoCache] = useState({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingWinningRounds, setIsLoadingWinningRounds] = useState(false);

  const [games, setGames] = useState([]);
  const [generationTitle, setGenerationTitle] = useState('🎉 번호 추첨 완료');
  const [activeGenOption, setActiveGenOption] = useState('OPT_RECOMMENDED'); // [변경] 기본값 = 추천 필터

  const [excludedNumbers, setExcludedNumbers] = useState([]);
  const [fixedNumbers, setFixedNumbers] = useState([]); // [신규] 고정수(반드시 포함할 번호)
  const [ballPickMode, setBallPickMode] = useState('EXCLUDE'); // 'EXCLUDE' | 'FIXED'
  const prefsLoadedRef = useRef(false);

  // [신규] 제외수 알고리즘 효과 검증
  const [isBacktestModalVisible, setIsBacktestModalVisible] = useState(false);
  const [backtestData, setBacktestData] = useState(null);
  const [backtestCount, setBacktestCount] = useState(100);
  const [isBacktesting, setIsBacktesting] = useState(false);

  // [신규] 백업·복원
  const [isRestoreModalVisible, setIsRestoreModalVisible] = useState(false);
  const [restoreText, setRestoreText] = useState('');

  const [showPatternThisWeek, setShowPatternThisWeek] = useState(false);
  const [showPattern1WeekAgo, setShowPattern1WeekAgo] = useState(false);
  const [showPattern2WeeksAgo, setShowPattern2WeeksAgo] = useState(false);

  const [manualSelectedNumbers, setManualSelectedNumbers] = useState([]);
  const [isManualModalVisible, setIsManualModalVisible] = useState(false);

  // 최신 당첨번호 수동 등록/삭제 모달
  const [isManualWinningModalVisible, setIsManualWinningModalVisible] = useState(false);
  const [inputWinningRound, setInputWinningRound] = useState('');
  const [inputWinningDate, setInputWinningDate] = useState('');
  const [inputWinningBalls, setInputWinningBalls] = useState([]);
  const [inputBonusBall, setInputBonusBall] = useState(null);

  const [isGeneratedModalVisible, setIsGeneratedModalVisible] = useState(false);
  const [isExcludeModalVisible, setIsExcludeModalVisible] = useState(false);
  const [isWinningModalVisible, setIsWinningModalVisible] = useState(false);
  const [isCameraModalVisible, setIsCameraModalVisible] = useState(false);
  const [isSavedModalVisible, setIsSavedModalVisible] = useState(false);

  const [isAnalysisModalVisible, setIsAnalysisModalVisible] = useState(false);
  const [analysisTargetData, setAnalysisTargetData] = useState(null);

  const [isQrResultModalVisible, setIsQrResultModalVisible] = useState(false);
  const [qrResultData, setQrResultData] = useState(null);

  const [savedSets, setSavedSets] = useState([]);
  const [savedViewMode, setSavedViewMode] = useState('ALL'); // [신규] 'ALL' 전체 묶어 보기 | 'DATE' 일자별 보기
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);

  const [winningTopRound, setWinningTopRound] = useState(INITIAL_LATEST_ROUND);
  const [searchRoundInput, setSearchRoundInput] = useState('');

  const totalSavedGamesCount = savedSets.reduce((sum, item) => sum + (item.games?.length || 0), 0);

  // [신규] 지금 저장하는 번호가 대조될 구매 회차
  //        (앱이 새 당첨번호를 아직 못 받았어도, 토요일 저녁 8시 판매 마감이 지났으면 다음 회차)
  const getPurchaseRound = () => Math.max(latestRound + 1, calculateOnSaleRound());

  const displayed15Rounds = Array.from({ length: 15 }, (_, i) => winningTopRound - i).filter((r) => r >= 1);
  const bottomRound = displayed15Rounds.length > 0 ? displayed15Rounds[displayed15Rounds.length - 1] : winningTopRound;

  const getLottoNumbersByRound = useCallback(
    (drwNo) => {
      const cached = lottoCache[drwNo];
      if (cached && cached.numbers && cached.numbers.length === 6 && !cached.isPending) {
        return cached;
      }
      return {
        drwNo,
        drwNoDate: calculateDrwDate(drwNo),
        numbers: [], // [버그수정] 가짜 번호(1~6) 대신 빈 값
        bnusNo: null,
        isPending: true,
      };
    },
    [lottoCache]
  );

  const prefetchRounds = useCallback(
    async (roundList, currentCache = lottoCache) => {
      const missingRounds = roundList.filter(
        (r) => !currentCache[r] || currentCache[r].isPending
      );
      if (missingRounds.length === 0) return currentCache;

      setIsLoadingWinningRounds(true);
      const updated = { ...currentCache };
      let hasChanges = false;

      try {
        const resHistory = await fetch(`${PRIMARY_CDN_HISTORY}?t=${Date.now()}`);
        if (resHistory.ok) {
          const tuples = await resHistory.json();
          tuples.forEach(([drwNo, date, numbers, bonus]) => {
            if (!updated[drwNo] || updated[drwNo].isPending) {
              updated[drwNo] = {
                drwNo,
                drwNoDate: date,
                numbers: numbers.sort((a, b) => a - b),
                bnusNo: bonus,
                isPending: false,
              };
              hasChanges = true;
            }
          });
        }
      } catch (err) {
        console.warn('[1차 히스토리 CDN 로드 실패] 2차 개별 호출로 폴백');
      }

      let stillMissing = roundList.filter((r) => !updated[r] || updated[r].isPending);
      if (stillMissing.length > 3) {
        // 빠진 회차가 많으면 동행복권 새 주소에서 전체 회차를 한 번에 받기
        const allList = await fetchOfficialNewList('all');
        allList.forEach((item) => {
          if (!updated[item.drwNo] || updated[item.drwNo].isPending) {
            updated[item.drwNo] = { ...item, isPending: false };
            hasChanges = true;
          }
        });
        stillMissing = roundList.filter((r) => !updated[r] || updated[r].isPending);
      }
      for (const r of stillMissing) {
        const fetched = await fetchLottoRoundWithFallback(r);
        if (fetched) {
          updated[r] = { ...fetched, isPending: false };
          hasChanges = true;
        }
        await new Promise((res) => setTimeout(res, 60));
      }

      try {
        if (hasChanges) {
          setLottoCache(updated);
          await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(updated));
        }
      } catch (e) {
        console.log('캐시 저장 실패:', e);
      } finally {
        setIsLoadingWinningRounds(false);
      }
      return updated;
    },
    [lottoCache]
  );

  useEffect(() => {
    if (isWinningModalVisible) {
      prefetchRounds(displayed15Rounds);
    }
  }, [isWinningModalVisible, winningTopRound, prefetchRounds]);

  // 과거 당첨 조합 목록 (데이터가 바뀔 때만 다시 계산)
  const pastSets = useMemo(() => buildPastComboSets(lottoCache), [lottoCache]);

  const getDynamicContextData = useCallback(() => {
    const round1 = getLottoNumbersByRound(latestRound);
    const round2 = latestRound > 1 ? getLottoNumbersByRound(latestRound - 1) : null;

    const list1 = round1 && !round1.isPending ? round1.numbers : [];
    const list2 = round2 && !round2.isPending ? round2.numbers : [];

    const doubleCarryOver = list1.filter((n) => list2.includes(n));

    const neighborSet = new Set();
    list1.forEach((num) => {
      if (num > 1) neighborSet.add(num - 1);
      if (num < 45) neighborSet.add(num + 1);
    });

    return {
      round1Numbers: list1,
      doubleCarryOver,
      neighborSet,
      pastComboSet: pastSets.pastComboSet,
      pastFiveSet: pastSets.pastFiveSet,
    };
  }, [latestRound, getLottoNumbersByRound, pastSets]);

  const generateStrictFilteredSet = useCallback(
    (excluded = [], fixed = []) => {
      const dynamicContext = getDynamicContextData();

      let attempts = 0;
      while (attempts < 20000) {
        attempts++;
        const candidate = generateBasicLottoSet(excluded, fixed);
        if (candidate.length < 6) return [];

        if (isStrictStatisticallyValid(candidate, dynamicContext)) {
          return candidate;
        }
      }

      attempts = 0;
      while (attempts < 5000) {
        attempts++;
        const candidate = generateBasicLottoSet(excluded, fixed);
        if (candidate.length < 6) return [];

        if (
          isEssentialValid(candidate) &&
          !getPopularPatternReason(candidate, dynamicContext.pastComboSet, dynamicContext.pastFiveSet)
        ) {
          return candidate;
        }
      }

      attempts = 0;
      while (attempts < 2000) {
        attempts++;
        const candidate = generateBasicLottoSet(excluded, fixed);
        if (candidate.length < 6) return [];
        const sum = candidate.reduce((acc, cur) => acc + cur, 0);
        if (
          sum >= 100 &&
          sum <= 180 &&
          !getPopularPatternReason(candidate, dynamicContext.pastComboSet, dynamicContext.pastFiveSet)
        ) {
          return candidate;
        }
      }

      return generateBasicLottoSet(excluded, fixed);
    },
    [getDynamicContextData]
  );

  // [고급 기능 2] 간이 휠링 시스템 (Abbreviated Wheeling System) 5게임 커버링 생성기
  const generateWheelingSystemSets = useCallback(
    (excluded = [], fixed = []) => {
      const fixedValid = fixed.filter((n) => !excluded.includes(n));
      const availablePool = allNumbers.filter((n) => !excluded.includes(n) && !fixedValid.includes(n));
      if (availablePool.length < 10) {
        Alert.alert('알림', '휠링 시스템을 가동하려면 최소 10개 이상의 후보수가 필요합니다.');
        return [];
      }

      const shuffled = [...availablePool].sort(() => 0.5 - Math.random());
      const wheelPool = shuffled.slice(0, 10).sort((a, b) => a - b);

      const wheelMasks = [
        [0, 1, 2, 3, 4, 5],
        [0, 2, 4, 6, 7, 8],
        [1, 3, 5, 6, 8, 9],
        [0, 3, 4, 7, 8, 9],
        [1, 2, 5, 6, 7, 9],
      ];

      // 고정수가 있으면 모든 게임에 고정수를 넣고, 남은 자리만 휠링 조합으로 채움
      const freeSlots = 6 - fixedValid.length;
      const wheelGames = wheelMasks.map((mask) =>
        [...fixedValid, ...mask.slice(0, freeSlots).map((idx) => wheelPool[idx])].sort((a, b) => a - b)
      );

      // [수정] 고정수가 많아 같은 조합이 겹치면, 겹친 줄은 다른 조합으로 다시 채움
      let queue = [...wheelGames];
      return makeUniqueGames(5, () =>
        queue.length > 0 ? queue.shift() : generateBasicLottoSet(excluded, fixedValid)
      );
    },
    [allNumbers]
  );

  // 역대 990개 2수 궁합 랭킹 맵
  const globalPairsRankingMap = useMemo(
    () => buildPairsRankingMap(lottoCache, latestRound),
    [latestRound, lottoCache]
  );

  const getPairAffinityCount = useCallback(
    (numA, numB) => {
      const key = `${Math.min(numA, numB)}-${Math.max(numA, numB)}`;
      return globalPairsRankingMap[key]?.count || 0;
    },
    [globalPairsRankingMap]
  );

  const repairCompatibilityInSet = useCallback(
    (originalNumbers) => {
      let currentNums = [...originalNumbers].sort((a, b) => a - b);
      let replacedLog = [];

      for (let pass = 0; pass < 3; pass++) {
        let badPairs = [];

        for (let i = 0; i < currentNums.length; i++) {
          for (let j = i + 1; j < currentNums.length; j++) {
            const n1 = currentNums[i];
            const n2 = currentNums[j];
            // [수정] 두 번호가 모두 고정수면 바꿀 수 없으므로 건너뜀
            if (fixedNumbers.includes(n1) && fixedNumbers.includes(n2)) continue;
            const count = getPairAffinityCount(n1, n2);
            if (count < 10) {
              badPairs.push({ n1, n2, count });
            }
          }
        }

        if (badPairs.length === 0) break;

        badPairs.sort((a, b) => a.count - b.count);
        const worstPair = badPairs[0];

        const getScoreInSet = (target) => {
          return currentNums
            .filter((n) => n !== target)
            .reduce((sum, other) => sum + getPairAffinityCount(target, other), 0);
        };

        // [수정] 고정수는 절대 빼지 않음
        const dropTarget = fixedNumbers.includes(worstPair.n1)
          ? worstPair.n2
          : fixedNumbers.includes(worstPair.n2)
          ? worstPair.n1
          : getScoreInSet(worstPair.n1) <= getScoreInSet(worstPair.n2)
          ? worstPair.n1
          : worstPair.n2;

        // [수정] 바꾼 결과가 인기 패턴(당첨금 나눠 가질 위험이 큰 조합)이면 후보에서 제외
        const isPopularAfter = (testSet) =>
          !!getPopularPatternReason(testSet, pastSets.pastComboSet, pastSets.pastFiveSet);

        const baseGroup = currentNums.filter((n) => n !== dropTarget);

        let candidates = [];
        for (let cand = 1; cand <= 45; cand++) {
          if (currentNums.includes(cand) || excludedNumbers.includes(cand)) continue;

          let allOver10 = true;
          let sumAffinity = 0;
          for (let baseNum of baseGroup) {
            const aff = getPairAffinityCount(cand, baseNum);
            if (aff < 10) {
              allOver10 = false;
              break;
            }
            sumAffinity += aff;
          }

          if (allOver10) {
            const testSet = [...baseGroup, cand].sort((a, b) => a - b);
            const sumVal = testSet.reduce((acc, cur) => acc + cur, 0);
            if (sumVal >= 100 && sumVal <= 180 && !isPopularAfter(testSet)) {
              candidates.push({ cand, sumAffinity });
            }
          }
        }

        if (candidates.length > 0) {
          candidates.sort((a, b) => b.sumAffinity - a.sumAffinity);
          const bestCand = candidates[0].cand;
          replacedLog.push({
            dropped: dropTarget,
            inserted: bestCand,
            reason: `상극 번호(${worstPair.n1}-${worstPair.n2}, ${worstPair.count}회) 배제`,
          });
          currentNums = [...baseGroup, bestCand].sort((a, b) => a - b);
        } else {
          let fallbackCand = null;
          let maxAff = -1;
          for (let cand = 1; cand <= 45; cand++) {
            if (currentNums.includes(cand) || excludedNumbers.includes(cand)) continue;
            if (isPopularAfter([...baseGroup, cand].sort((a, b) => a - b))) continue;
            const affSum = baseGroup.reduce((s, b) => s + getPairAffinityCount(cand, b), 0);
            if (affSum > maxAff) {
              maxAff = affSum;
              fallbackCand = cand;
            }
          }
          if (fallbackCand) {
            replacedLog.push({
              dropped: dropTarget,
              inserted: fallbackCand,
              reason: `최고 누적 케미 점수 대체`,
            });
            currentNums = [...baseGroup, fallbackCand].sort((a, b) => a - b);
          } else {
            break; // 바꿀 수 있는 번호가 없으면 멈춤
          }
        }
      }

      return { repairedNumbers: currentNums, replacedLog };
    },
    [getPairAffinityCount, excludedNumbers, fixedNumbers, pastSets]
  );

  const handleOptimizeSavedGameCompatibility = async (itemId, gameIdx) => {
    const targetSet = savedSets.find((s) => s.id === itemId);
    if (!targetSet) return;
    const targetGame = targetSet.games[gameIdx];

    const { repairedNumbers, replacedLog } = repairCompatibilityInSet(targetGame);

    if (replacedLog.length === 0) {
      Alert.alert(
        '궁합 완벽 보장',
        '선택하신 6개 번호 간 모든 2수 궁합(15쌍)이 이미 10회 이상 함께 출현한 황금 케미 조합입니다!'
      );
      return;
    }

    const logMessages = replacedLog
      .map((log) => `• [${log.dropped}번] ➔ [${log.inserted}번] (${log.reason})`)
      .join('\n');

    Alert.alert(
      '2수 궁합 최적화 제안',
      `10회 미만 출현 궁합 번호를 배제하고 최고 케미 대체수로 보정했습니다.\n\n${logMessages}\n\n기존: [${targetGame.join(
        ', '
      )}]\n변경: [${repairedNumbers.join(', ')}]\n\n이 번호로 갱신하시겠습니까?`,
      [
        { text: '취소', style: 'cancel' },
        {
          text: '반영하기',
          onPress: async () => {
            try {
              const updated = savedSets.map((item) => {
                if (item.id === itemId) {
                  const newGames = [...item.games];
                  newGames[gameIdx] = repairedNumbers;
                  return { ...item, games: newGames };
                }
                return item;
              });

              setSavedSets(updated);
              await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));

              if (isAnalysisModalVisible) {
                const flatList = getFlatSavedGames();
                const foundIdx = flatList.findIndex(
                  (fg) => fg.id === itemId && fg.gIdx === gameIdx
                );
                const result = calculateNumbersAnalysis(
                  repairedNumbers,
                  latestRound,
                  `저장 번호 정밀 분석 (${gameLabels[gameIdx] || '수동'})`,
                  `저장일시: ${targetSet.date} | 2수 궁합 최적화 완료`,
                  null,
                  'SAVED',
                  foundIdx !== -1 ? foundIdx : 0,
                  targetSet.targetRound
                );
                setAnalysisTargetData(result);
              }

              Alert.alert('반영 완료', '궁합이 개선된 최적 번호로 보관함이 업데이트되었습니다.');
            } catch (e) {
              Alert.alert('오류', '저장번호를 업데이트하는 중 문제가 발생했습니다.');
            }
          },
        },
      ]
    );
  };

  const get10ExclusionAnalytics = useCallback(
    () => computeExclusionAnalytics(lottoCache, latestRound),
    [lottoCache, latestRound]
  );

  const runBacktest = (count) => {
    setBacktestCount(count);
    setIsBacktesting(true);
    // 계산 중 표시가 먼저 보이도록 살짝 늦게 실행
    setTimeout(() => {
      try {
        const res = runExclusionBacktest(lottoCacheRef.current || lottoCache, latestRound, count);
        setBacktestData({ ...res, count });
      } catch (e) {
        Alert.alert('검증 오류', '과거 데이터를 계산하는 중 문제가 발생했습니다.');
      } finally {
        setIsBacktesting(false);
      }
    }, 60);
  };

  const handleApplySingleAlgorithm = (numbersList, label) => {
    if (!numbersList || numbersList.length === 0) {
      Alert.alert('알림', `${label} 조건에 해당하는 번호가 없습니다.`);
      return;
    }

    const merged = Array.from(new Set([...excludedNumbers, ...numbersList]))
      .filter((n) => !fixedNumbers.includes(n)) // 고정수는 제외하지 않음
      .sort((a, b) => a - b);
    if (merged.length > 39) {
      Alert.alert('알림', `제외수가 ${merged.length}개로 한도(39개)를 초과하여 추가할 수 없습니다.`);
      return;
    }

    setExcludedNumbers(merged);
    Alert.alert(
      '제외수 등록 완료',
      `${label} (${numbersList.length}개): [${numbersList.join(', ')}]\n\n제외수에 정상 반영되었습니다.`
    );
  };

  // [신규] ⑪ 인기 번호 줄이기: 많은 사람이 고르는 번호를 조금 빼서 32~45가 더 많이 들어가게 함
  //        (확률은 같고, 당첨 시 나눠 가질 위험을 줄이는 목적. 매번 무작위로 골라 모두 같은 번호가 되지 않게 함)
  const applyPopularNumberReduction = () => {
    const monthPool = Array.from({ length: 12 }, (_, i) => i + 1).filter(
      (n) => n !== 7 && !fixedNumbers.includes(n)
    );
    const picked = [];
    while (picked.length < 4 && monthPool.length > 0) {
      picked.push(monthPool.splice(Math.floor(Math.random() * monthPool.length), 1)[0]);
    }
    const next = [...(fixedNumbers.includes(7) ? [] : [7]), ...picked].sort((a, b) => a - b);
    setExcludedNumbers(next);
    Alert.alert(
      '인기 번호 줄이기 완료',
      `기존 제외수를 지우고 ${next.length}개로 새로 설정했습니다.\n\n제외 번호: [${next.join(', ')}]\n\n※ 당첨 확률은 같고, 1등이 됐을 때 당첨금을 나눠 가질 위험을 줄이는 목적이에요.`
    );
  };

  const applySmart10AlgorithmSet = () => {
    const { algo10_TopScores } = get10ExclusionAnalytics();
    if (algo10_TopScores.length === 0) {
      Alert.alert('알림', '추천 제외수를 산출할 데이터가 부족합니다.');
      return;
    }
    const filteredTop = algo10_TopScores.filter((n) => !fixedNumbers.includes(n));
    setExcludedNumbers(filteredTop);
    Alert.alert(
      '10대 알고리즘 추천 완료',
      `종합 가중치 평가를 거친 ${filteredTop.length}개 정밀 제외수가 설정되었습니다.${
        filteredTop.length < algo10_TopScores.length ? ' (고정수는 자동으로 빼고 적용)' : ''
      }\n\n제외 번호: [${filteredTop.join(', ')}]`
    );
  };

  // [고급 기능 3] 회귀 주기 표준편차 Z-Score 계산 함수
  // - 당첨번호 분석 시에는 현재 회차(baseRound)를 제외한 직전 회차(baseRound - 1)까지를 기준으로 계산
  const calculateCycleZScores = useCallback(
    (numbers, calcEndRound) => {
      const zScores = {};

      numbers.forEach((num) => {
        if (calcEndRound < 1) {
          zScores[num] = {
            mean: '-',
            stdDev: '-',
            zVal: '0.00',
            status: '첫 회차(비교없음)',
            color: '#64748b',
          };
          return;
        }

        const intervals = [];
        let lastSeenRound = null;

        for (let r = 1; r <= calcEndRound; r++) {
          const rData = getLottoNumbersByRound(r);
          if (rData && rData.numbers && !rData.isPending && rData.numbers.includes(num)) {
            if (lastSeenRound !== null) {
              intervals.push(r - lastSeenRound);
            }
            lastSeenRound = r;
          }
        }

        const currentGap = lastSeenRound !== null ? calcEndRound - lastSeenRound : calcEndRound;

        if (intervals.length >= 2) {
          const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
          const variance =
            intervals.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / intervals.length;
          const stdDev = Math.sqrt(variance) || 1;
          const z = (currentGap - mean) / stdDev;

          let status = '정상 흐름';
          let color = '#059669';
          if (z >= 1.5) {
            status = '🔴 평균보다 오래 쉼';
            color = '#dc2626';
          } else if (z < -0.5) {
            status = '🔵 평균보다 자주 나옴';
            color = '#2563eb';
          }

          zScores[num] = {
            mean: mean.toFixed(1),
            stdDev: stdDev.toFixed(1),
            zVal: z.toFixed(2),
            status,
            color,
          };
        } else {
          zScores[num] = {
            mean: '-',
            stdDev: '-',
            zVal: '0.00',
            status: '기록 부족',
            color: '#64748b',
          };
        }
      });

      return zScores;
    },
    [getLottoNumbersByRound]
  );

  // 공용 정밀 분석 데이터 생성기 (당첨번호 분석: 현재 회차 제외 이전 회차까지 기준 / 저장번호 분석: 최신 회차 포함 기준)
  const calculateNumbersAnalysis = useCallback(
    (
      targetNumbers,
      baseRound,
      titleText,
      subText,
      bonusNum = null,
      sourceType = null,
      sourceIndex = null,
      savedTargetRound = null
    ) => {
      if (!targetNumbers || targetNumbers.length < 6) return null;

      const nums = [...targetNumbers].sort((a, b) => a - b);
      const numSet = new Set(nums);

      // 비교 기준 종료 회차: 당첨번호 정밀분석은 현재 회차(baseRound)를 제외한 직전 회차(baseRound - 1)까지!
      const historyEndRound = sourceType === 'WINNING' ? baseRound - 1 : latestRound;

      let rank3Count = 0;
      let rank4Count = 0;
      let rank5Count = 0;

      for (let r = 1; r <= historyEndRound; r++) {
        const rData = getLottoNumbersByRound(r);
        if (!rData || !rData.numbers || rData.isPending) continue;
        const matches = rData.numbers.filter((n) => numSet.has(n)).length;
        if (matches === 5) rank3Count++;
        else if (matches === 4) rank4Count++;
        else if (matches === 3) rank5Count++;
      }

      const oddCount = nums.filter((n) => n % 2 !== 0).length;
      const evenCount = 6 - oddCount;
      const sum = nums.reduce((acc, cur) => acc + cur, 0);
      const lowCount = nums.filter((n) => n <= 22).length;
      const highCount = 6 - lowCount;
      const currentAC = calculateACValue(nums);

      let carryOverNumbers = [];
      let prevRoundComparison = null;

      if (sourceType === 'WINNING') {
        if (baseRound > 1) {
          const prevRoundData = getLottoNumbersByRound(baseRound - 1);
          if (prevRoundData && prevRoundData.numbers && !prevRoundData.isPending) {
            const prevNums = [...prevRoundData.numbers].sort((a, b) => a - b);
            carryOverNumbers = nums.filter((n) => prevNums.includes(n));

            const prevNeighborPool = new Set();
            prevNums.forEach((pn) => {
              if (pn > 1) prevNeighborPool.add(pn - 1);
              if (pn < 45) prevNeighborPool.add(pn + 1);
            });
            const neighborHits = nums.filter((n) => prevNeighborPool.has(n));

            const prevSum = prevNums.reduce((acc, cur) => acc + cur, 0);
            const prevOdd = prevNums.filter((n) => n % 2 !== 0).length;
            const prevEven = 6 - prevOdd;
            const prevLow = prevNums.filter((n) => n <= 22).length;
            const prevHigh = 6 - prevLow;
            const prevAC = calculateACValue(prevNums);
            const bonusPromoted = prevRoundData.bnusNo ? nums.includes(prevRoundData.bnusNo) : false;

            prevRoundComparison = {
              prevRoundNo: baseRound - 1,
              prevDate: prevRoundData.drwNoDate,
              prevNumbers: prevNums,
              prevBonus: prevRoundData.bnusNo,
              carryOverNumbers,
              neighborHits,
              bonusPromoted,
              prevSum,
              sumDiff: sum - prevSum,
              prevOdd,
              prevEven,
              prevLow,
              prevHigh,
              prevAC,
              acDiff: currentAC - prevAC,
            };
          }
        }
      } else {
        const latestOfficialData = getLottoNumbersByRound(latestRound);
        if (latestOfficialData && latestOfficialData.numbers && !latestOfficialData.isPending) {
          carryOverNumbers = nums.filter((n) => latestOfficialData.numbers.includes(n));
        }
      }

      // [신규] 저장번호 전용: 구매 회차(선택된 회차) 당첨번호와 흐름 비교
      //        구매 회차가 없거나 아직 추첨 전이면 최신 회차와 비교
      let savedComparison = null;
      if (sourceType === 'SAVED') {
        const wantedRound = Number(savedTargetRound) || null;
        let compareRound = latestRound;
        let fallbackNote = null;

        if (!wantedRound) {
          fallbackNote = `구매 회차 미지정 · 최신 제${latestRound}회와 비교`;
        } else {
          const wantedData = getLottoNumbersByRound(wantedRound);
          if (wantedRound > latestRound || wantedData.isPending) {
            fallbackNote = `제${wantedRound}회 추첨 전 · 최신 제${latestRound}회와 비교`;
          } else {
            compareRound = wantedRound;
          }
        }

        const winData = getLottoNumbersByRound(compareRound);
        if (winData && !winData.isPending && winData.numbers && winData.numbers.length === 6) {
          const winNums = [...winData.numbers].sort((a, b) => a - b);
          const matchedNumbers = nums.filter((n) => winNums.includes(n));
          const neighborPool = new Set();
          winNums.forEach((wn) => {
            if (wn > 1) neighborPool.add(wn - 1);
            if (wn < 45) neighborPool.add(wn + 1);
          });
          const neighborHits = nums.filter((n) => !winNums.includes(n) && neighborPool.has(n));
          const bonusMatched = winData.bnusNo ? nums.includes(winData.bnusNo) : false;
          const winSum = winNums.reduce((acc, cur) => acc + cur, 0);
          const winOdd = winNums.filter((n) => n % 2 !== 0).length;
          const winLow = winNums.filter((n) => n <= 22).length;
          const result = checkSingleRoundResult(nums, winNums, winData.bnusNo);

          savedComparison = {
            compareRound,
            wantedRound,
            fallbackNote,
            winDate: winData.drwNoDate,
            winNumbers: winNums,
            winBonus: winData.bnusNo,
            matchedNumbers,
            neighborHits,
            bonusMatched,
            winSum,
            sumDiff: winSum - sum,
            winOdd,
            winEven: 6 - winOdd,
            winLow,
            winHigh: 6 - winLow,
            result,
          };
        } else {
          savedComparison = { compareRound, wantedRound, fallbackNote, unavailable: true };
        }
      }

      // 최근 30회 출현 빈도: 당첨번호 정밀분석은 현재 회차(baseRound)를 제외한 (baseRound - 30 ~ baseRound - 1) 구간만 집계
      const recent30Counts = {};
      nums.forEach((n) => (recent30Counts[n] = 0));
      if (historyEndRound >= 1) {
        const startR = Math.max(1, historyEndRound - 29);
        for (let r = historyEndRound; r >= startR; r--) {
          const rData = getLottoNumbersByRound(r);
          if (rData && rData.numbers && !rData.isPending) {
            rData.numbers.forEach((n) => {
              if (numSet.has(n)) {
                recent30Counts[n] = (recent30Counts[n] || 0) + 1;
              }
            });
          }
        }
      }

      // 미출현 주기(텀): 당첨번호 정밀분석은 baseRound - 1부터 역순으로 직전 당첨까지 걸린 회차 수 산출
      const absenceWeeks = {};
      nums.forEach((n) => {
        if (historyEndRound < 1) {
          absenceWeeks[n] = -1; // 제1회차 표시용
          return;
        }
        let count = 0;
        for (let r = historyEndRound; r >= 1; r--) {
          const rData = getLottoNumbersByRound(r);
          if (rData && rData.numbers && !rData.isPending && rData.numbers.includes(n)) {
            break;
          }
          count++;
        }
        absenceWeeks[n] = count;
      });

      // Z-Score 회귀 주기 통계 (당첨번호는 baseRound - 1까지, 저장번호는 latestRound까지)
      const zScores = calculateCycleZScores(nums, historyEndRound);

      // 15개 2수 조합 매핑
      // [수정] 당첨번호 분석은 그 회차와 이후 회차를 빼고, 직전 회차까지의 기록으로만 궁합 랭킹 계산
      const pairRankingMap =
        sourceType === 'WINNING' ? buildPairsRankingMap(lottoCache, baseRound - 1) : globalPairsRankingMap;
      const internal15Pairs = [];
      for (let i = 0; i < nums.length; i++) {
        for (let j = i + 1; j < nums.length; j++) {
          const n1 = nums[i];
          const n2 = nums[j];
          const key = `${Math.min(n1, n2)}-${Math.max(n1, n2)}`;
          const globalInfo = pairRankingMap[key] || { rank: 990, count: 0, percentile: '100.0' };
          internal15Pairs.push({
            n1,
            n2,
            count: globalInfo.count,
            globalRank: globalInfo.rank,
            percentile: globalInfo.percentile,
          });
        }
      }

      internal15Pairs.sort((a, b) => b.count - a.count);
      const lowPairCount = internal15Pairs.filter((p) => p.count < 10).length;

      // [신규] 인기 패턴 검사
      //        당첨번호 분석은 그 회차 이전의 당첨번호와만 비교
      const sets = sourceType === 'WINNING' ? buildPastComboSets(lottoCache, baseRound - 1) : pastSets;
      const popularPatternReason = getPopularPatternReason(nums, sets.pastComboSet, sets.pastFiveSet);

      const { deadRows, deadCols, rowCounts, colCounts } = getPaperDeadPattern(nums);

      const numbersCompareSlot1 =
        sourceType === 'WINNING'
          ? (baseRound > 1 ? getLottoNumbersByRound(baseRound - 1)?.numbers || [] : [])
          : getLottoNumbersByRound(latestRound)?.numbers || [];
      const numbersCompareSlot2 =
        sourceType === 'WINNING'
          ? (baseRound > 2 ? getLottoNumbersByRound(baseRound - 2)?.numbers || [] : [])
          : (latestRound > 1 ? getLottoNumbersByRound(latestRound - 1)?.numbers || [] : []);
      const numbersCompareSlot3 =
        sourceType === 'WINNING'
          ? (baseRound > 3 ? getLottoNumbersByRound(baseRound - 3)?.numbers || [] : [])
          : (latestRound > 2 ? getLottoNumbersByRound(latestRound - 2)?.numbers || [] : []);

      const primeNumbers = nums.filter((n) => PRIME_SET_WITH_ONE.has(n));
      const compositeNumbers = nums.filter((n) => !PRIME_SET_WITH_ONE.has(n));
      const mult3Numbers = nums.filter((n) => n % 3 === 0);
      const mult5Numbers = nums.filter((n) => n % 5 === 0);
      const twinNumbers = nums.filter((n) => TWIN_NUMBERS.has(n));

      const endDigitMap = {};
      nums.forEach((n) => {
        const d = n % 10;
        if (!endDigitMap[d]) endDigitMap[d] = [];
        endDigitMap[d].push(n);
      });
      const sameEndPairs = Object.entries(endDigitMap).filter(([_, list]) => list.length >= 2);
      const distinctEndsCount = Object.keys(endDigitMap).length;

      const consecutivePairsList = [];
      for (let i = 0; i < nums.length - 1; i++) {
        if (nums[i + 1] - nums[i] === 1) {
          consecutivePairsList.push(`${nums[i]}-${nums[i + 1]}`);
        }
      }

      const validAbsences = nums.map((n) => Math.max(0, absenceWeeks[n]));
      const minAbsenceVal = Math.min(...validAbsences);
      const hotNumbersInSet = nums.filter((n) => Math.max(0, absenceWeeks[n]) === minAbsenceVal);

      const maxAbsenceVal = Math.max(...validAbsences);
      const coldNumbersInSet = nums.filter((n) => Math.max(0, absenceWeeks[n]) === maxAbsenceVal);

      return {
        numbers: nums,
        bonusNum,
        titleText,
        subText,
        sourceType,
        sourceIndex,
        baseRound,
        historyEndRound,
        prevRoundComparison,
        savedComparison,
        numbersCompareSlot1,
        numbersCompareSlot2,
        numbersCompareSlot3,
        rank3Count,
        rank4Count,
        rank5Count,
        oddCount,
        evenCount,
        sum,
        lowCount,
        highCount,
        carryOverNumbers,
        recent30Counts,
        absenceWeeks,
        zScores,
        distinctEndsCount,
        internal15Pairs,
        lowPairCount,
        popularPatternReason,
        rowCounts,
        colCounts,
        deadRowCount: deadRows,
        deadColCount: deadCols,
        primeNumbers,
        compositeNumbers,
        mult3Numbers,
        mult5Numbers,
        twinNumbers,
        sameEndPairs,
        consecutivePairsList,
        minAbsenceVal,
        hotNumbersInSet,
        maxAbsenceVal,
        coldNumbersInSet,
      };
    },
    [latestRound, getLottoNumbersByRound, globalPairsRankingMap, calculateCycleZScores, lottoCache, pastSets]
  );

  const getFlatSavedGames = useCallback(() => {
    const flat = [];
    savedSets.forEach((item) => {
      item.games.forEach((g, gIdx) => {
        const label = item.games.length === 1 ? '수동' : gameLabels[gIdx];
        flat.push({
          id: item.id,
          date: item.date,
          targetRound: item.targetRound,
          game: g,
          gIdx,
          gameLabel: label,
        });
      });
    });
    return flat;
  }, [savedSets, gameLabels]);

  const handleDeleteGameFromAnalysis = (targetIndex) => {
    const flatList = getFlatSavedGames();
    if (targetIndex < 0 || targetIndex >= flatList.length) return;
    const target = flatList[targetIndex];

    Alert.alert('저장 번호 삭제', `${target.gameLabel} 게임을 보관함에서 삭제하시겠습니까?`, [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: async () => {
          try {
            const updated = savedSets
              .map((item) => {
                if (item.id === target.id) {
                  const remainingGames = item.games.filter((_, idx) => idx !== target.gIdx);
                  return { ...item, games: remainingGames };
                }
                return item;
              })
              .filter((item) => item.games.length > 0);

            setSavedSets(updated);
            await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));

            const newFlat = [];
            updated.forEach((item) => {
              item.games.forEach((g, gIdx) => {
                const label = item.games.length === 1 ? '수동' : gameLabels[gIdx];
                newFlat.push({
                  id: item.id,
                  date: item.date,
                  targetRound: item.targetRound,
                  game: g,
                  gIdx,
                  gameLabel: label,
                });
              });
            });

            if (newFlat.length === 0) {
              setIsAnalysisModalVisible(false);
              Alert.alert('삭제 완료', '모든 저장 번호가 삭제되었습니다.');
            } else {
              const nextIdx = Math.min(targetIndex, newFlat.length - 1);
              const nextTarget = newFlat[nextIdx];
              const result = calculateNumbersAnalysis(
                nextTarget.game,
                latestRound,
                `저장 번호 정밀 분석 (${nextTarget.gameLabel})`,
                `저장일시: ${nextTarget.date} | 최신 제${latestRound}회 공식 기준 심층 분석`,
                null,
                'SAVED',
                nextIdx,
                nextTarget.targetRound
              );
              setAnalysisTargetData(result);
            }
          } catch (e) {
            Alert.alert('삭제 오류', '게임을 삭제하는 중 문제가 발생했습니다.');
          }
        },
      },
    ]);
  };

  const navigateWinningAnalysis = async (targetRound) => {
    if (targetRound < 1 || targetRound > latestRound) return;
    let roundData = getLottoNumbersByRound(targetRound);
    let updatedCache = { ...lottoCache };
    let cacheModified = false;

    if (roundData.isPending) {
      const fetched = await fetchLottoRoundWithFallback(targetRound);
      if (fetched) {
        roundData = { ...fetched, isPending: false };
        updatedCache[fetched.drwNo] = roundData;
        cacheModified = true;
      }
    }

    if (targetRound > 1) {
      const prevData = getLottoNumbersByRound(targetRound - 1);
      if (prevData.isPending) {
        const fetchedPrev = await fetchLottoRoundWithFallback(targetRound - 1);
        if (fetchedPrev) {
          updatedCache[fetchedPrev.drwNo] = { ...fetchedPrev, isPending: false };
          cacheModified = true;
        }
      }
    }

    if (cacheModified) {
      setLottoCache(updatedCache);
      await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(updatedCache));
    }

    if (roundData.isPending || !roundData.numbers || roundData.numbers.length < 6) {
      Alert.alert('알림', `제 ${targetRound}회 당첨번호를 아직 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.`);
      return;
    }

    const result = calculateNumbersAnalysis(
      roundData.numbers,
      targetRound,
      `제 ${targetRound}회 당첨번호 정밀 분석`,
      targetRound > 1
        ? `제${targetRound}회 제외 · 직전 제${targetRound - 1}회까지 누적 기준 비교`
        : `제1회 첫 추첨 공식 당첨결과 심층 분석`,
      roundData.bnusNo,
      'WINNING',
      targetRound
    );
    setAnalysisTargetData(result);
  };

  const navigateSavedAnalysis = (targetIndex) => {
    const flatList = getFlatSavedGames();
    if (targetIndex < 0 || targetIndex >= flatList.length) return;
    const target = flatList[targetIndex];

    const result = calculateNumbersAnalysis(
      target.game,
      latestRound,
      `저장 번호 정밀 분석 (${target.gameLabel})`,
      `저장일시: ${target.date} | 최신 제${latestRound}회 공식 기준 심층 분석`,
      null,
      'SAVED',
      targetIndex,
      target.targetRound
    );
    setAnalysisTargetData(result);
  };

  const toggleExcludeNumber = (num) => {
    if (ballPickMode === 'FIXED') {
      toggleFixedNumber(num);
      return;
    }
    if (excludedNumbers.includes(num)) {
      setExcludedNumbers(excludedNumbers.filter((n) => n !== num));
    } else {
      if (excludedNumbers.length >= 39) {
        Alert.alert('알림', '최소 6개의 번호는 남아있어야 합니다 (최대 39개 제외).');
        return;
      }
      setExcludedNumbers([...excludedNumbers, num].sort((a, b) => a - b));
      if (fixedNumbers.includes(num)) setFixedNumbers(fixedNumbers.filter((n) => n !== num));
    }
  };

  // [신규] 고정수 선택/해제 (최대 5개, 제외수와 겹치면 제외수에서 빠짐)
  const toggleFixedNumber = (num) => {
    if (fixedNumbers.includes(num)) {
      setFixedNumbers(fixedNumbers.filter((n) => n !== num));
      return;
    }
    if (fixedNumbers.length >= MAX_FIXED_NUMBERS) {
      Alert.alert('알림', `고정수는 최대 ${MAX_FIXED_NUMBERS}개까지 정할 수 있습니다.`);
      return;
    }
    setFixedNumbers([...fixedNumbers, num].sort((a, b) => a - b));
    if (excludedNumbers.includes(num)) setExcludedNumbers(excludedNumbers.filter((n) => n !== num));
  };

  const handleInvertExcludeNumbers = () => {
    const inverted = allNumbers.filter((n) => !excludedNumbers.includes(n) && !fixedNumbers.includes(n));
    if (inverted.length > 39) {
      Alert.alert('반전 불가', '최소 6개의 번호는 남아있어야 합니다.');
      return;
    }
    setExcludedNumbers(inverted);
  };

  const toggleManualNumber = (num) => {
    if (manualSelectedNumbers.includes(num)) {
      setManualSelectedNumbers(manualSelectedNumbers.filter((n) => n !== num));
    } else {
      if (manualSelectedNumbers.length >= 6) {
        Alert.alert('알림', '로또 번호는 6개까지만 선택할 수 있습니다.');
        return;
      }
      setManualSelectedNumbers([...manualSelectedNumbers, num].sort((a, b) => a - b));
    }
  };

  const handleSaveManualNumbers = async () => {
    if (manualSelectedNumbers.length !== 6) {
      Alert.alert('알림', '번호를 6개 모두 선택해 주세요.');
      return;
    }
    const now = new Date();
    const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(
      now.getDate()
    ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const newEntry = {
      id: Date.now().toString(),
      date: `${dateStr} (수동)`,
      games: [manualSelectedNumbers],
      targetRound: getPurchaseRound(), // [수정] 토요일 판매 마감 이후면 다음 회차로 저장
    };
    try {
      const updated = [newEntry, ...savedSets];
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      setSavedSets(updated);
      setIsManualModalVisible(false);
      Alert.alert('등록 완료', '선택한 6개 번호가 저장함에 보관되었습니다.', [
        { text: '확인', onPress: () => setIsSavedModalVisible(true) },
      ]);
    } catch (e) {
      Alert.alert('저장 실패', '수동 번호를 저장하는 중 오류가 발생했습니다.');
    }
  };

  const handleWinningRoundChange = (roundText) => {
    setInputWinningRound(roundText);
    const rNum = parseInt(roundText.trim(), 10);
    if (!isNaN(rNum) && lottoCache[rNum] && !lottoCache[rNum].isPending) {
      const target = lottoCache[rNum];
      setInputWinningDate(target.drwNoDate || calculateDrwDate(rNum));
      setInputWinningBalls(target.numbers || []);
      setInputBonusBall(target.bnusNo || null);
    }
  };

  const openManualWinningModal = () => {
    const nextRound = (latestRound + 1).toString();
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    setInputWinningRound(nextRound);
    setInputWinningDate(dateStr);
    setInputWinningBalls([]);
    setInputBonusBall(null);
    setIsManualWinningModalVisible(true);
  };

  const toggleInputWinningBall = (num) => {
    if (inputWinningBalls.includes(num)) {
      setInputWinningBalls(inputWinningBalls.filter((n) => n !== num));
    } else if (inputBonusBall === num) {
      setInputBonusBall(null);
    } else {
      if (inputWinningBalls.length < 6) {
        setInputWinningBalls([...inputWinningBalls, num].sort((a, b) => a - b));
      } else if (inputBonusBall === null) {
        setInputBonusBall(num);
      } else {
        Alert.alert('알림', '당첨번호 6개와 보너스번호 1개가 이미 모두 선택되었습니다.');
      }
    }
  };

  const handleSaveManualWinningRound = async () => {
    const roundNum = parseInt(inputWinningRound.trim(), 10);
    if (isNaN(roundNum) || roundNum < 1) {
      Alert.alert('입력 오류', '유효한 회차 번호를 입력해 주세요.');
      return;
    }
    if (inputWinningBalls.length !== 6) {
      Alert.alert('입력 오류', '당첨번호 6개를 모두 선택해 주세요.');
      return;
    }
    if (inputBonusBall === null) {
      Alert.alert('입력 오류', '보너스 번호 1개를 선택해 주세요.');
      return;
    }

    const newWinningData = {
      drwNo: roundNum,
      drwNoDate: inputWinningDate.trim() || calculateDrwDate(roundNum),
      numbers: [...inputWinningBalls].sort((a, b) => a - b),
      bnusNo: inputBonusBall,
      isPending: false,
    };

    const updatedCache = { ...lottoCache, [roundNum]: newWinningData };
    setLottoCache(updatedCache);

    if (roundNum >= latestRound) {
      setLatestRound(roundNum);
      setWinningTopRound(roundNum);
    }

    try {
      await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(updatedCache));
      setIsManualWinningModalVisible(false);
      Alert.alert('반영 완료', `제 ${roundNum}회 당첨번호가 앱에 성공적으로 수동 등록되었습니다.`);
    } catch (e) {
      Alert.alert('저장 실패', '수동 당첨번호를 저장하는 중 오류가 발생했습니다.');
    }
  };

  const handleDeleteManualWinningRound = () => {
    const roundNum = parseInt(inputWinningRound.trim(), 10);
    if (isNaN(roundNum) || roundNum < 1) {
      Alert.alert('오류', '삭제할 유효한 회차 번호를 입력해 주세요.');
      return;
    }

    if (!lottoCache[roundNum]) {
      Alert.alert('알림', `제 ${roundNum}회 당첨번호는 등록되어 있지 않습니다.`);
      return;
    }

    Alert.alert(
      '당첨번호 삭제 확인',
      `제 ${roundNum}회 당첨번호 데이터를 기기 캐시 및 목록에서 완전히 삭제하시겠습니까?`,
      [
        { text: '취소', style: 'cancel' },
        {
          text: '삭제',
          style: 'destructive',
          onPress: async () => {
            try {
              const updatedCache = { ...lottoCache };
              delete updatedCache[roundNum];

              const validRounds = Object.keys(updatedCache)
                .map(Number)
                .filter((r) => !isNaN(r) && updatedCache[r] && !updatedCache[r].isPending);
              const maxRound = validRounds.length > 0 ? Math.max(...validRounds) : INITIAL_LATEST_ROUND;

              setLottoCache(updatedCache);
              setLatestRound(maxRound);
              setWinningTopRound(maxRound);

              await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(updatedCache));
              setIsManualWinningModalVisible(false);
              Alert.alert('삭제 완료', `제 ${roundNum}회 당첨번호가 삭제되었습니다.`);
            } catch (e) {
              Alert.alert('삭제 실패', '당첨번호를 삭제하는 중 오류가 발생했습니다.');
            }
          },
        },
      ]
    );
  };

  // ================= [자동 갱신] 저장된 마지막 회차 이후 새 회차를 모두 받아오기 =================
  const lottoCacheRef = useRef({});
  const isSyncingRef = useRef(false);

  useEffect(() => {
    lottoCacheRef.current = lottoCache;
  }, [lottoCache]);

  const runAutoSync = useCallback(async () => {
    if (isSyncingRef.current) return { added: [], skipped: true };
    isSyncingRef.current = true;

    try {
      const base = lottoCacheRef.current || {};
      const knownRounds = Object.keys(base)
        .map(Number)
        .filter((r) => base[r] && !base[r].isPending);
      const storedMax = knownRounds.length > 0 ? Math.max(...knownRounds) : 0;
      // [수정] 날짜 계산값만 믿지 않고, 저장된 마지막 회차 + 1은 항상 직접 확인
      const targetRound = Math.max(calculateCurrentLatestRound(), storedMax + 1);
      const log = [];
      const newEntries = {};

      // 여러 회차가 밀려 있으면 전체 목록으로 한 번에 채우기
      if (targetRound - storedMax > 3) {
        const allList = await fetchOfficialNewList('all');
        allList.forEach((item) => {
          if (item.drwNo > storedMax) newEntries[item.drwNo] = { ...item, isPending: false };
        });
      }

      // 남은 회차는 한 회차씩 순서대로 확인 (아직 발표 전이면 거기서 멈춤)
      let r = storedMax + 1;
      while (r <= targetRound + 1) {
        if (!newEntries[r]) {
          const roundLog = [];
          const fetched = await fetchLottoRoundWithFallback(r, roundLog);
          if (!fetched) {
            log.push(...roundLog.map((line) => `제${r}회 · ${line}`));
            break;
          }
          newEntries[r] = { ...fetched, isPending: false };
        }
        r++;
      }

      const added = Object.keys(newEntries).map(Number).sort((a, b) => a - b);
      if (added.length === 0) return { added: [], triedRound: storedMax + 1, log };

      const merged = { ...lottoCacheRef.current, ...newEntries };
      const newMax = Math.max(storedMax, ...added);
      lottoCacheRef.current = merged;
      setLottoCache(merged);
      setLatestRound(newMax);
      setWinningTopRound(newMax);
      await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(merged));
      return { added, newMax };
    } catch (e) {
      console.log('[자동 갱신 실패]', e?.message);
      return { added: [], error: true, log: [`오류: ${e?.message || '알 수 없음'}`] };
    } finally {
      isSyncingRef.current = false;
    }
  }, []);

  // 앱을 다시 열 때(백그라운드 → 화면) 자동 확인
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') runAutoSync();
    });
    return () => sub.remove();
  }, [runAutoSync]);

  // 앱이 켜져 있는 동안 10분마다 자동 확인 (토요일 추첨 직후 대비)
  useEffect(() => {
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') runAutoSync();
    }, AUTO_SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [runAutoSync]);

  const handleRefreshLatestRound = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);

    try {
      const result = await runAutoSync();
      if (result.added && result.added.length > 0) {
        Alert.alert('동기화 완료', `제 ${result.newMax}회까지 당첨번호가 반영되었습니다. (새로 받은 회차 ${result.added.length}개)`);
      } else if (result.skipped) {
        Alert.alert('갱신 중', '이미 자동 갱신이 진행 중입니다. 잠시 후 다시 확인해 주세요.');
      } else {
        const detail = result.log && result.log.length > 0 ? `\n\n[확인 결과]\n${result.log.join('\n')}` : '';
        Alert.alert(
          '갱신 안내',
          `제 ${result.triedRound || latestRound + 1}회 당첨번호를 받아오지 못했습니다. 아직 발표 전이거나 서버에 연결할 수 없습니다.\n[✏️ 수동] 버튼으로 직접 등록할 수도 있습니다.${detail}`
        );
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    const initApp = async () => {
      let localCache = {};

      try {
        const stored = await AsyncStorage.getItem(CACHE_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          // [버그수정] 이전 버전 버그로 잘못 저장된 회차(키와 회차번호 불일치) 자동 정리
          Object.keys(parsed || {}).forEach((key) => {
            const item = parsed[key];
            if (
              item &&
              Number(item.drwNo) === Number(key) &&
              Array.isArray(item.numbers) &&
              item.numbers.length === 6 &&
              !item.isPending
            ) {
              localCache[key] = item;
            }
          });
        }
      } catch (e) {
        console.log('캐시 로드 실패:', e);
      }

      if (Array.isArray(LOCAL_HISTORY_DATA) && LOCAL_HISTORY_DATA.length > 0) {
        LOCAL_HISTORY_DATA.forEach(([drwNo, date, numbers, bonus]) => {
          if (!localCache[drwNo]) {
            localCache[drwNo] = {
              drwNo,
              drwNoDate: date,
              numbers: numbers.sort((a, b) => a - b),
              bnusNo: bonus,
              isPending: false,
            };
          }
        });
      }

      if (LOCAL_LATEST_DATA && LOCAL_LATEST_DATA.returnValue === 'success') {
        const lNum = LOCAL_LATEST_DATA.drwNo;
        if (!localCache[lNum]) {
          localCache[lNum] = {
            drwNo: lNum,
            drwNoDate: LOCAL_LATEST_DATA.drwNoDate,
            numbers: [
              LOCAL_LATEST_DATA.drwtNo1,
              LOCAL_LATEST_DATA.drwtNo2,
              LOCAL_LATEST_DATA.drwtNo3,
              LOCAL_LATEST_DATA.drwtNo4,
              LOCAL_LATEST_DATA.drwtNo5,
              LOCAL_LATEST_DATA.drwtNo6,
            ].sort((a, b) => a - b),
            bnusNo: LOCAL_LATEST_DATA.bnusNo,
            firstWinamnt: LOCAL_LATEST_DATA.firstWinamnt,
            isPending: false,
          };
        }
      }

      const currentStoredMax = Math.max(...Object.keys(localCache).map(Number), 1248);
      setLatestRound(currentStoredMax);
      setWinningTopRound(currentStoredMax);
      setLottoCache(localCache);

      lottoCacheRef.current = localCache;
      await runAutoSync(); // 앱 시작 시 새 회차 자동 확인
    };

    initApp();
    loadSavedSets();
    loadNumberPrefs();
  }, []);

  // [신규] 제외수·고정수를 기기에 저장 (앱을 껐다 켜도 유지)
  const loadNumberPrefs = async () => {
    try {
      const raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        const prefs = JSON.parse(raw);
        const fixed = sanitizeNumberList(prefs.fixedNumbers, MAX_FIXED_NUMBERS);
        setFixedNumbers(fixed);
        setExcludedNumbers(sanitizeNumberList(prefs.excludedNumbers, 39).filter((n) => !fixed.includes(n)));
      }
    } catch (e) {
      console.log('설정 로드 실패:', e);
    } finally {
      prefsLoadedRef.current = true;
    }
  };

  useEffect(() => {
    if (!prefsLoadedRef.current) return;
    AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ excludedNumbers, fixedNumbers })).catch(() => {});
  }, [excludedNumbers, fixedNumbers]);

  const changeSavedViewMode = (mode) => {
    setSavedViewMode(mode);
    AsyncStorage.setItem(SAVED_VIEW_MODE_KEY, mode).catch(() => {});
  };

  const loadSavedSets = async () => {
    try {
      const mode = await AsyncStorage.getItem(SAVED_VIEW_MODE_KEY);
      if (mode === 'ALL' || mode === 'DATE') setSavedViewMode(mode);
    } catch (e) {
      console.log('보기 방식 로드 실패:', e);
    }
    try {
      const data = await AsyncStorage.getItem(STORAGE_KEY);
      if (data) setSavedSets(JSON.parse(data));
    } catch (e) {
      console.log('로드 에러:', e);
    }
  };

  const checkSingleRoundResult = (gameNumbers, winningNumbers, bonusNumber) => {
    if (!winningNumbers || winningNumbers.length < 6) {
      return { rank: '조회 대기', grade: 0, color: '#64748b', bg: '#f1f5f9' };
    }
    const matchCount = gameNumbers.filter((n) => winningNumbers.includes(n)).length;
    const matchBonus = gameNumbers.includes(bonusNumber);

    if (matchCount === 6) return { rank: '🥇 1등 당첨!', grade: 1, color: '#dc2626', bg: '#fee2e2' };
    if (matchCount === 5 && matchBonus) return { rank: '🥈 2등 당첨!', grade: 2, color: '#d97706', bg: '#fef3c7' };
    if (matchCount === 5) return { rank: '🥉 3등 당첨', grade: 3, color: '#2563eb', bg: '#eff6ff' };
    if (matchCount === 4) return { rank: '🎁 4등 (5만원)', grade: 4, color: '#059669', bg: '#ecfdf5' };
    if (matchCount === 3) return { rank: '🎟️ 5등 (5천원)', grade: 5, color: '#4f46e5', bg: '#eef2ff' };
    return { rank: `${matchCount}개 일치 (낙첨)`, grade: 0, color: '#64748b', bg: '#f1f5f9' };
  };

  const calculateHistoricalWins = (gameNumbers) => {
    const counts = { total: 0, r1: 0, r2: 0, r3: 0, r4: 0, r5: 0 };
    for (let round = 1; round <= latestRound; round++) {
      const roundData = getLottoNumbersByRound(round);
      if (!roundData || roundData.isPending) continue;
      const result = checkSingleRoundResult(gameNumbers, roundData.numbers, roundData.bnusNo);
      if (result.grade > 0) {
        counts.total += 1;
        if (result.grade === 1) counts.r1 += 1;
        else if (result.grade === 2) counts.r2 += 1;
        else if (result.grade === 3) counts.r3 += 1;
        else if (result.grade === 4) counts.r4 += 1;
        else if (result.grade === 5) counts.r5 += 1;
      }
    }
    return counts;
  };

  const handleExportPDF = async () => {
    if (savedSets.length === 0) {
      Alert.alert('알림', '저장된 로또 번호가 없습니다.');
      return;
    }

    const rowsHtml = savedSets
      .map((item) => {
        const gamesHtml = item.games
          .map((g, gIdx) => {
            const label = item.games.length === 1 ? '수동' : gameLabels[gIdx];
            const hist = calculateHistoricalWins(g);
            const ballsHtml = g
              .map(
                (n) => `
                  <span style="display:inline-block; width:26px; height:26px; line-height:26px; border-radius:50%; background-color:${getBallColor(
                    n
                  )}; color:#fff; text-align:center; font-weight:bold; font-size:12px; margin:0 2px;">
                    ${n}
                  </span>`
              )
              .join('');

            return `
              <tr style="border-bottom: 1px solid #e2e8f0;">
                <td style="padding: 8px 6px; font-weight: bold; text-align: center; color: #1e293b;">${label}</td>
                <td style="padding: 8px 6px;">${ballsHtml}</td>
                <td style="padding: 8px 6px; font-size: 11px; color: #475569; text-align: center;">
                  <strong>총 ${hist.total}회</strong><br/>
                  (1등:${hist.r1} / 2등:${hist.r2} / 3등:${hist.r3} / 4등:${hist.r4} / 5등:${hist.r5})
                </td>
              </tr>`;
          })
          .join('');

        return `
          <div style="margin-bottom: 18px; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #ffffff;">
            <div style="background-color: #f1f5f9; padding: 8px 12px; font-size: 13px; font-weight: bold; color: #334155;">
              📅 저장일시: ${item.date} &nbsp;|&nbsp; 🎯 구매 회차: ${item.targetRound ? `제${item.targetRound}회` : '미지정'}
            </div>
            <table style="width: 100%; border-collapse: collapse; font-family: sans-serif;">
              <thead>
                <tr style="background: #f8fafc; border-bottom: 1px solid #e2e8f0; font-size: 12px; color: #64748b;">
                  <th style="padding: 6px; width: 14%;">구분</th>
                  <th style="padding: 6px; width: 50%;">로또 번호</th>
                  <th style="padding: 6px; width: 36%;">역대 당첨 횟수</th>
                </tr>
              </thead>
              <tbody>
                ${gamesHtml}
              </tbody>
            </table>
          </div>`;
      })
      .join('');

    const fullHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>로또 저장번호 목록</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 20px; color: #0f172a; }
            h1 { font-size: 20px; text-align: center; color: #1e3a8a; margin-bottom: 4px; }
            .sub-title { font-size: 12px; text-align: center; color: #64748b; margin-bottom: 20px; }
          </style>
        </head>
        <body>
          <h1>🎰 나의 로또 보관함 번호 목록</h1>
          <div class="sub-title">기준 회차: 제${latestRound}회 (공식 서버 동기화)</div>
          ${rowsHtml}
        </body>
      </html>`;

    try {
      if (Platform.OS === 'web') {
        const printWindow = window.open('', '_blank');
        if (printWindow) {
          printWindow.document.write(fullHtml);
          printWindow.document.close();
          printWindow.focus();
          printWindow.print();
        }
      } else {
        await Print.printAsync({ html: fullHtml });
      }
    } catch (e) {
      Alert.alert('인쇄 오류', 'PDF 인쇄 창을 여는 중 문제가 발생했습니다.');
    }
  };

  const handleExportExcel = async () => {
    if (savedSets.length === 0) {
      Alert.alert('알림', '저장된 로또 번호가 없습니다.');
      return;
    }

    let csvString = '\uFEFF저장일시,구매회차,게임구분,번호1,번호2,번호3,번호4,번호5,번호6,역대총당첨,1등,2등,3등,4등,5등\n';
    savedSets.forEach((item) => {
      item.games.forEach((g, gIdx) => {
        const label = item.games.length === 1 ? '수동' : gameLabels[gIdx];
        const hist = calculateHistoricalWins(g);
        const safeDate = item.date.replace(/,/g, '');
        csvString += `"${safeDate}","${item.targetRound || ''}","${label}",${g[0]},${g[1]},${g[2]},${g[3]},${g[4]},${g[5]},${hist.total},${hist.r1},${hist.r2},${hist.r3},${hist.r4},${hist.r5}\n`;
      });
    });

    try {
      if (Platform.OS === 'web') {
        const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.setAttribute('href', url);
        link.setAttribute('download', `lotto_saved_numbers_${Date.now()}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        const fileUri = `${FileSystem.cacheDirectory}lotto_saved_numbers_${Date.now()}.csv`;
        await FileSystem.writeAsStringAsync(fileUri, csvString, {
          encoding: FileSystem.EncodingType.UTF8,
        });

        const isSharingAvailable = await Sharing.isAvailableAsync();
        if (isSharingAvailable) {
          await Sharing.shareAsync(fileUri, {
            mimeType: 'text/csv',
            dialogTitle: '로또 번호 엑셀(CSV) 내보내기',
            UTI: 'public.comma-separated-values-text',
          });
        } else {
          Alert.alert('알림', '파일 공유 기능을 지원하지 않는 기기입니다.');
        }
      }
    } catch (e) {
      Alert.alert('내보내기 오류', '엑셀 파일을 생성하는 중 문제가 발생했습니다.');
    }
  };

  const handleOpenQrScanner = async () => {
    if (!permission || !permission.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert('카메라 권한 필요', '로또 QR코드를 스캔하려면 카메라 권한을 허용해주세요.');
        return;
      }
    }
    setScanned(false);
    setIsCameraModalVisible(true);
  };

  const handleBarcodeScanned = async ({ data }) => {
    if (scanned) return;
    setScanned(true);

    if (data.includes('dhlottery.co.kr') && (data.includes('?v=') || data.includes('&v='))) {
      const parsed = parseLottoQrUrl(data);

      if (!parsed) {
        Alert.alert('인식 오류', '유효한 로또 복권 QR 코드가 아닙니다.', [
          { text: '다시 스캔', onPress: () => setScanned(false) },
        ]);
        return;
      }

      try {
        let winInfo = getLottoNumbersByRound(parsed.round);
        if (winInfo.isPending) {
          const fetched = await fetchLottoRoundWithFallback(parsed.round);
          if (fetched) {
            winInfo = { ...fetched, isPending: false };
            const updated = { ...lottoCache, [fetched.drwNo]: winInfo };
            setLottoCache(updated);
            await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(updated));
          }
        }

        const gameResults = parsed.games.map((g) =>
          checkSingleRoundResult(g, winInfo.numbers, winInfo.bnusNo)
        );

        setQrResultData({
          round: parsed.round,
          games: parsed.games,
          winningInfo: winInfo,
          results: gameResults,
        });

        setIsCameraModalVisible(false);
        setIsQrResultModalVisible(true);
      } catch (e) {
        Alert.alert('대조 오류', '당첨결과를 확인하는 중 문제가 발생했습니다.', [
          { text: '다시 시도', onPress: () => setScanned(false) },
        ]);
      }
    } else if (data.startsWith('http://') || data.startsWith('https://')) {
      Alert.alert('외부 링크 인식', data, [
        { text: '다시 스캔', onPress: () => setScanned(false) },
        {
          text: '브라우저 열기',
          onPress: () => {
            setIsCameraModalVisible(false);
            Linking.openURL(data);
          },
        },
      ]);
    } else {
      Alert.alert('인식 결과', data, [{ text: '다시 스캔', onPress: () => setScanned(false) }]);
    }
  };

  const openInNaverSearch = (round = null) => {
    const query = round ? `로또645 ${round}회 1등판매점` : '로또645 1등판매점';
    Linking.openURL(`https://m.search.naver.com/search.naver?query=${encodeURIComponent(query)}`);
  };

  const handleSearchWinningRound = () => {
    const r = parseInt(searchRoundInput.trim(), 10);
    if (r >= 1 && r <= latestRound) {
      setWinningTopRound(r);
      setSearchRoundInput('');
    } else {
      Alert.alert('입력 오류', `1회부터 ${latestRound}회 사이 숫자를 입력해 주세요.`);
    }
  };

  const handleGenerateWithOptions = useCallback(
    (optionType) => {
      const availableCount = 45 - excludedNumbers.length;
      if (availableCount < 6) {
        Alert.alert('알림', '제외수가 너무 많습니다. 최소 6개 이상의 후보 번호가 필요합니다.');
        return;
      }

      setActiveGenOption(optionType);
      let newGames = [];
      let title = '';

      // [수정] 5게임이 서로 겹치지 않게 + 이번 구매 회차용으로 이미 저장한 조합과도 겹치지 않게
      const purchaseRound = Math.max(latestRound + 1, calculateOnSaleRound());
      const blockedKeys = new Set();
      savedSets.forEach((item) => {
        if (item.targetRound === purchaseRound) {
          item.games.forEach((g) => blockedKeys.add([...g].sort((a, b) => a - b).join('-')));
        }
      });

      if (optionType === 'NORMAL') {
        newGames = makeUniqueGames(5, () => generateBasicLottoSet(excludedNumbers, fixedNumbers), blockedKeys);
        title = '🎲 기본 무작위 5세트 생성';
      } else if (optionType === 'OPT_STRICT') {
        newGames = makeUniqueGames(5, () => generateStrictFilteredSet(excludedNumbers, fixedNumbers), blockedKeys);
        title = '📊 12대 정밀 필터링 5세트 생성';
      } else if (optionType === 'OPT_RECOMMENDED') {
        newGames = makeUniqueGames(
          5,
          () => generateRecommendedSet(excludedNumbers, fixedNumbers, pastSets),
          blockedKeys
        );
        title = '✅ 추천 필터 5세트 생성';
      } else if (optionType === 'OPT_WHEELING') {
        newGames = generateWheelingSystemSets(excludedNumbers, fixedNumbers);
        title = '🎯 10수 압축 휠링 5세트 생성';
      }

      if (newGames.length === 0) {
        Alert.alert('알림', '조건에 맞는 새 조합을 만들 수 없습니다. 제외수나 고정수를 줄여 주세요.');
        return;
      }

      setGames(newGames);
      setGenerationTitle(title);
      setIsGeneratedModalVisible(true);

      if (newGames.length < 5 && optionType !== 'OPT_WHEELING') {
        Alert.alert(
          '알림',
          `제외수·고정수 조건으로는 서로 다른 조합을 ${newGames.length}개만 만들 수 있었어요.\n같은 번호를 두 번 사지 않도록 ${newGames.length}게임만 보여드려요.`
        );
      }
    },
    [excludedNumbers, fixedNumbers, generateStrictFilteredSet, generateWheelingSystemSets, pastSets, latestRound, savedSets]
  );

  const handleGenerateOpposite = () => {
    if (savedSets.length === 0) {
      Alert.alert('알림', '저장된 번호가 없습니다. 먼저 번호를 저장해주세요.');
      return;
    }

    const savedNumbersSet = new Set();
    savedSets.forEach((entry) => {
      entry.games.forEach((g) => {
        g.forEach((num) => savedNumbersSet.add(num));
      });
    });

    const fixedForOpposite = fixedNumbers.filter((n) => !excludedNumbers.includes(n));
    const oppositePool = Array.from({ length: 45 }, (_, i) => i + 1).filter(
      (n) => !savedNumbersSet.has(n) && !excludedNumbers.includes(n) && !fixedForOpposite.includes(n)
    );

    if (oppositePool.length < 6 - fixedForOpposite.length) {
      Alert.alert(
        '반대번호 생성 불가',
        `저장된 번호를 제외하고 남은 번호가 부족합니다. 최소 6개 이상이어야 합니다.`
      );
      return;
    }

    // [수정] 반대번호 5게임도 서로 겹치지 않게
    const newGames = makeUniqueGames(5, () => {
      const selected = new Set(fixedForOpposite); // 고정수는 반대번호에도 포함
      const tempPool = [...oppositePool];
      while (selected.size < 6 && tempPool.length > 0) {
        const rIdx = Math.floor(Math.random() * tempPool.length);
        selected.add(tempPool[rIdx]);
        tempPool.splice(rIdx, 1);
      }
      return Array.from(selected).sort((a, b) => a - b);
    });

    setGames(newGames);
    setGenerationTitle(`⚡ 반대번호 생성 (후보 ${oppositePool.length}개)`);
    setIsSavedModalVisible(false);
    setIsGeneratedModalVisible(true);
  };

  const handleSaveCurrentGames = async () => {
    if (games.length === 0) return;
    const now = new Date();
    const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(
      now.getDate()
    ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const purchaseRound = getPurchaseRound();

    // [수정] 같은 회차용으로 이미 저장된 조합은 다시 저장하지 않음 (저장 버튼을 두 번 눌러도 중복 안 됨)
    const alreadySaved = new Set();
    savedSets.forEach((item) => {
      if (item.targetRound === purchaseRound) {
        item.games.forEach((g) => alreadySaved.add([...g].sort((a, b) => a - b).join('-')));
      }
    });
    const gamesToSave = games.filter((g) => !alreadySaved.has([...g].sort((a, b) => a - b).join('-')));
    if (gamesToSave.length === 0) {
      Alert.alert('알림', `이 번호들은 이미 제 ${purchaseRound}회용으로 보관함에 저장되어 있습니다.`);
      return;
    }

    const newEntry = { id: Date.now().toString(), date: dateStr, games: gamesToSave, targetRound: purchaseRound };
    try {
      const updated = [newEntry, ...savedSets];
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      setSavedSets(updated);
      Alert.alert(
        '저장 완료',
        `생성된 ${gamesToSave.length}게임이 제 ${purchaseRound}회용으로 저장되었습니다.${
          gamesToSave.length < games.length ? `\n(이미 저장된 ${games.length - gamesToSave.length}게임은 빼고 저장)` : ''
        }\n(보관함에서 회차 표시를 누르면 바꿀 수 있어요)`
      );
    } catch (e) {
      Alert.alert('저장 실패', '번호를 저장하는 중 문제가 발생했습니다.');
    }
  };

  // [신규] 저장 묶음의 구매 회차 바꾸기
  const updateSetTargetRound = async (itemId, round) => {
    const updated = savedSets.map((item) => (item.id === itemId ? { ...item, targetRound: round } : item));
    setSavedSets(updated);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch (e) {
      Alert.alert('저장 실패', '구매 회차를 바꾸는 중 오류가 발생했습니다.');
    }
  };

  const handleChangeTargetRound = (item) => {
    const current = item.targetRound;
    Alert.alert(
      '구매 회차 지정',
      `${item.date}에 함께 저장된 ${item.games.length}게임을 어느 회차 결과와 대조할까요?\n현재: ${
        current ? `제 ${current}회` : '지정 안 됨 (항상 최신 회차와 대조)'
      }`,
      [
        { text: `제 ${latestRound}회 (이미 추첨됨)`, onPress: () => updateSetTargetRound(item.id, latestRound) },
        { text: `제 ${latestRound + 1}회 (이번 주)`, onPress: () => updateSetTargetRound(item.id, latestRound + 1) },
        { text: `제 ${latestRound + 2}회 (다음 주)`, onPress: () => updateSetTargetRound(item.id, latestRound + 2) },
        { text: '취소', style: 'cancel' },
      ]
    );
  };

  // [신규] 백업: 보관함·제외수·고정수를 글자로 만들어 카톡/메모 등에 보내기
  const handleBackupData = async () => {
    if (savedSets.length === 0 && excludedNumbers.length === 0 && fixedNumbers.length === 0) {
      Alert.alert('알림', '백업할 데이터가 없습니다.');
      return;
    }
    const payload = {
      app: BACKUP_APP_ID,
      version: 1,
      exportedAt: formatNowForSave(),
      savedSets,
      excludedNumbers,
      fixedNumbers,
    };
    try {
      await Share.share({
        title: '로또 앱 백업',
        message: JSON.stringify(payload),
      });
    } catch (e) {
      Alert.alert('백업 오류', '백업 내용을 보내는 중 문제가 발생했습니다.');
    }
  };

  const applyRestore = async (data, mode) => {
    try {
      const incoming = sanitizeSavedSets(data.savedSets);
      let nextSets;
      if (mode === 'REPLACE') {
        nextSets = incoming;
      } else {
        const existingIds = new Set(savedSets.map((s) => s.id));
        const existingGames = new Set(savedSets.flatMap((s) => s.games.map((g) => g.join('-'))));
        const additions = incoming
          .map((item) => ({ ...item, games: item.games.filter((g) => !existingGames.has(g.join('-'))) }))
          .filter((item) => item.games.length > 0)
          .map((item) => (existingIds.has(item.id) ? { ...item, id: `${item.id}_r${Date.now()}` } : item));
        nextSets = [...additions, ...savedSets];
      }

      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(nextSets));
      setSavedSets(nextSets);

      const fixed = sanitizeNumberList(data.fixedNumbers, MAX_FIXED_NUMBERS);
      const excluded = sanitizeNumberList(data.excludedNumbers, 39).filter((n) => !fixed.includes(n));
      if (mode === 'REPLACE' || fixed.length > 0 || excluded.length > 0) {
        setFixedNumbers(fixed);
        setExcludedNumbers(excluded);
      }

      const gameCount = nextSets.reduce((sum, s) => sum + s.games.length, 0);
      setRestoreText('');
      setIsRestoreModalVisible(false);
      Alert.alert('복원 완료', `보관함에 총 ${gameCount}게임이 있습니다.`);
    } catch (e) {
      Alert.alert('복원 실패', '데이터를 저장하는 중 오류가 발생했습니다.');
    }
  };

  const handleRestoreData = () => {
    const text = restoreText.trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) {
      Alert.alert('복원 오류', '백업 내용을 찾을 수 없습니다. 백업할 때 보낸 글을 통째로 붙여넣어 주세요.');
      return;
    }
    let data;
    try {
      data = JSON.parse(text.slice(start, end + 1));
    } catch (e) {
      Alert.alert('복원 오류', '백업 내용이 잘렸거나 바뀌었습니다. 처음부터 끝까지 다시 복사해 주세요.');
      return;
    }
    if (!data || data.app !== BACKUP_APP_ID) {
      Alert.alert('복원 오류', '이 앱의 백업 내용이 아닙니다.');
      return;
    }
    const incomingCount = sanitizeSavedSets(data.savedSets).reduce((sum, s) => sum + s.games.length, 0);
    Alert.alert(
      '복원 방법 선택',
      `백업 날짜: ${data.exportedAt || '알 수 없음'}\n백업 속 번호: ${incomingCount}게임\n\n지금 보관함과 어떻게 할까요?`,
      [
        { text: '취소', style: 'cancel' },
        { text: '합치기', onPress: () => applyRestore(data, 'MERGE') },
        { text: '덮어쓰기', style: 'destructive', onPress: () => applyRestore(data, 'REPLACE') },
      ]
    );
  };

  const handleDeleteSingleGame = (itemId, gameIdx) => {
    Alert.alert('1게임 삭제', '선택하신 게임 번호를 삭제하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: async () => {
          try {
            const updated = savedSets
              .map((item) => {
                if (item.id === itemId) {
                  const remainingGames = item.games.filter((_, idx) => idx !== gameIdx);
                  return { ...item, games: remainingGames };
                }
                return item;
              })
              .filter((item) => item.games.length > 0);

            setSavedSets(updated);
            await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
          } catch (e) {
            Alert.alert('삭제 오류', '게임을 삭제하는 중 문제가 발생했습니다.');
          }
        },
      },
    ]);
  };

  const handleDeleteAllSavedSets = () => {
    if (savedSets.length === 0) {
      Alert.alert('알림', '삭제할 저장 번호가 없습니다.');
      return;
    }

    Alert.alert(
      '⚠️ 전체 삭제 확인',
      '보관함에 저장된 모든 로또 번호를 완전히 삭제하시겠습니까?\n삭제된 번호는 복구할 수 없습니다.',
      [
        { text: '취소', style: 'cancel' },
        {
          text: '모두 삭제',
          style: 'destructive',
          onPress: async () => {
            try {
              setSavedSets([]);
              await AsyncStorage.removeItem(STORAGE_KEY);
              Alert.alert('삭제 완료', '모든 저장 번호가 깨끗이 삭제되었습니다.');
            } catch (e) {
              Alert.alert('오류', '전체 삭제 중 문제가 발생했습니다.');
            }
          },
        },
      ]
    );
  };

  // [신규] 저장 번호 1게임 화면 (일자별 보기 / 전체 묶어 보기 공용)
  const renderSavedGameRow = (item, g, gIdx, gameLabel, showMeta = false) => {
    const compareRound = item.targetRound || latestRound;
    const compareInfo = getLottoNumbersByRound(compareRound);
    const compareNumbers = compareInfo.isPending ? [] : compareInfo.numbers;
    const compareBonus = compareInfo.isPending ? null : compareInfo.bnusNo;
    const lastResult = compareInfo.isPending
      ? { rank: `⏳ 제${compareRound}회 추첨 대기`, grade: 0, color: '#b45309', bg: '#fef3c7' }
      : checkSingleRoundResult(g, compareNumbers, compareBonus);
    const hist = savedHistoryMap[g.join('-')] || calculateHistoricalWins(g);

    return (
                      <View key={`saved-${item.id}-${gIdx}`} style={styles.savedGameItem}>
                        {showMeta && (
                          <TouchableOpacity
                            onPress={() => handleChangeTargetRound(item)}
                            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                            activeOpacity={0.7}
                          >
                            <Text style={styles.allModeMetaText}>
                              📅 {item.date} ·{' '}
                              <Text style={{ color: item.targetRound ? '#047857' : '#b45309', fontWeight: '800' }}>
                                {item.targetRound
                                  ? `🎯 제${item.targetRound}회용${compareInfo.isPending ? ' (추첨 전)' : ''} ✎`
                                  : `🎯 회차 미지정 ✎`}
                              </Text>
                            </Text>
                          </TouchableOpacity>
                        )}
                        <View style={styles.savedRowTop}>
                          <View style={styles.gameTopLeftGroup}>
                            <View style={styles.miniBadge}>
                              <Text style={styles.miniBadgeText}>{gameLabel}</Text>
                            </View>
                            <View style={[styles.resultBadge, { backgroundColor: lastResult.bg }]}>
                              <Text style={[styles.resultBadgeText, { color: lastResult.color }]}>
                                {lastResult.rank}
                              </Text>
                            </View>
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                            <TouchableOpacity
                              style={styles.optimizeAffinBtn}
                              onPress={() => handleOptimizeSavedGameCompatibility(item.id, gIdx)}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                            >
                              <Text style={styles.optimizeAffinBtnText}>⚡ 궁합대체</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={styles.analysisSmallBtn}
                              onPress={() => {
                                const flatList = getFlatSavedGames();
                                const foundIdx = flatList.findIndex((fg) => fg.id === item.id && fg.gIdx === gIdx);
                                const analysisResult = calculateNumbersAnalysis(
                                  g,
                                  latestRound,
                                  `저장 번호 정밀 분석 (${gameLabel})`,
                                  `저장일시: ${item.date} | 최신 제${latestRound}회 공식 기준 심층 분석`,
                                  null,
                                  'SAVED',
                                  foundIdx !== -1 ? foundIdx : 0,
                                  item.targetRound
                                );
                                setAnalysisTargetData(analysisResult);
                                setIsAnalysisModalVisible(true);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                            >
                              <Text style={styles.analysisSmallBtnText}>📊 정밀분석</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={styles.singleGameDeleteTouch}
                              onPress={() => handleDeleteSingleGame(item.id, gIdx)}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                            >
                              <Text style={styles.singleGameDeleteText}>✕ 삭제</Text>
                            </TouchableOpacity>
                          </View>
                        </View>

                        <View style={styles.savedBallsRow}>
                          {g.map((n) => {
                            const isMatched = compareNumbers.includes(n);
                            const isBonusMatched = compareBonus !== null && n === compareBonus;
                            return (
                              <View
                                key={`s-ball-${n}`}
                                style={[
                                  styles.miniBall,
                                  { backgroundColor: getBallColor(n) },
                                  isMatched && styles.matchedBallHighlight,
                                  isBonusMatched && styles.bonusBallHighlight,
                                ]}
                              >
                                <Text style={styles.miniBallText}>{n}</Text>
                                {isMatched && <Text style={styles.matchMark}>✓</Text>}
                                {isBonusMatched && <Text style={styles.bonusMark}>B</Text>}
                              </View>
                            );
                          })}
                        </View>

                        <View style={styles.historyStatsBox}>
                          <Text style={styles.historyStatsTitle}>
                            📊 동행복권 누적 당첨 횟수:
                            <Text style={styles.historyTotalText}> 총 {hist.total}회</Text>
                          </Text>
                          <Text style={styles.historyDetailText}>
                            (1등: {hist.r1}회 / 2등: {hist.r2}회 / 3등: {hist.r3}회 / 4등: {hist.r4}회 / 5등: {hist.r5}회)
                          </Text>
                        </View>
                      </View>
    );
  };

  // [신규] 전체 묶어 보기용 목록 (최신 저장 순으로 1, 2, 3… 번호)
  const allSavedGamesFlat = useMemo(() => {
    const list = [];
    savedSets.forEach((item) => {
      item.games.forEach((g, gIdx) => list.push({ item, g, gIdx }));
    });
    return list;
  }, [savedSets]);

  // [신규] 전체 구매 회차 한 번에 바꾸기
  const handleChangeAllTargetRound = () => {
    const applyAll = async (round) => {
      const updated = savedSets.map((item) => ({ ...item, targetRound: round }));
      setSavedSets(updated);
      try {
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
        Alert.alert('변경 완료', `저장된 번호 ${totalSavedGamesCount}게임을 모두 제 ${round}회용으로 바꿨습니다.`);
      } catch (e) {
        Alert.alert('저장 실패', '구매 회차를 바꾸는 중 오류가 발생했습니다.');
      }
    };
    Alert.alert(
      '전체 구매 회차 바꾸기',
      `저장된 번호 ${totalSavedGamesCount}게임 전부를 어느 회차와 대조할까요?\n(QR로 담은 번호도 함께 바뀌어요)`,
      [
        { text: `제 ${latestRound}회 (이미 추첨됨)`, onPress: () => applyAll(latestRound) },
        { text: `제 ${latestRound + 1}회 (이번 주)`, onPress: () => applyAll(latestRound + 1) },
        { text: `제 ${latestRound + 2}회 (다음 주)`, onPress: () => applyAll(latestRound + 2) },
        { text: '취소', style: 'cancel' },
      ]
    );
  };

  const latestWinningInfo = getLottoNumbersByRound(latestRound);
  // [성능개선] 화면이 다시 그려질 때마다 반복 계산하지 않도록 캐싱
  const analytics10 = useMemo(() => get10ExclusionAnalytics(), [get10ExclusionAnalytics]);
  const savedHistoryMap = useMemo(() => {
    const map = {};
    savedSets.forEach((item) => {
      item.games.forEach((g) => {
        const key = g.join('-');
        if (!map[key]) map[key] = calculateHistoricalWins(g);
      });
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSets, lottoCache, latestRound]);

  return (
    <View style={styles.fullScreenContainer}>
      <StatusBar style="dark" translucent={true} backgroundColor="transparent" />

      <ImageBackground
        source={require('./assets/main_bg.png')}
        style={styles.backgroundImage}
        resizeMode="stretch"
      >
        <TouchableOpacity
          style={styles.goldCoinTrigger}
          onPress={() => handleGenerateWithOptions(activeGenOption)}
          activeOpacity={0.65}
        />

        <View style={styles.menuGridContainer}>
          <View style={styles.menuGridRow}>
            {/* 1. 당첨번호 조회 */}
            <TouchableOpacity
              style={styles.menuGridItem}
              onPress={() => {
                setWinningTopRound(latestRound);
                setIsWinningModalVisible(true);
                runAutoSync();
              }}
              activeOpacity={0.6}
            />
            {/* 2. 제외수 설정 */}
            <TouchableOpacity
              style={styles.menuGridItem}
              onPress={() => setIsExcludeModalVisible(true)}
              activeOpacity={0.6}
            />
          </View>

          <View style={styles.menuGridRow}>
            {/* 3. 저장된 번호 보관함 */}
            <TouchableOpacity
              style={styles.menuGridItem}
              onPress={() => setIsSavedModalVisible(true)}
              activeOpacity={0.6}
            >
              {totalSavedGamesCount > 0 && (
                <View style={styles.mainBadgeCounter}>
                  <Text style={styles.mainBadgeCounterText}>
                    {totalSavedGamesCount > 99 ? '99+' : totalSavedGamesCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            {/* 4. QR 스캔 */}
            <TouchableOpacity
              style={styles.menuGridItem}
              onPress={handleOpenQrScanner}
              activeOpacity={0.6}
            />
          </View>
        </View>
      </ImageBackground>

      {/* [모달 2] 5세트 추첨 결과 모달 */}
      <Modal
        visible={isGeneratedModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsGeneratedModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.bottomModalContainer}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>{generationTitle}</Text>
                <Text style={styles.modalSubtitle}>
                  {activeGenOption === 'OPT_RECOMMENDED'
                    ? '무작위 + 인기 패턴만 회피 (당첨금 나눠 가질 위험↓)'
                    : activeGenOption === 'OPT_WHEELING'
                    ? '10수 압축 조합 (당첨 보장은 없음)'
                    : activeGenOption === 'OPT_STRICT'
                    ? '12대 필터 + 끝수다양성 + 직전이웃수 + 인기패턴 회피'
                    : '제외수 반영 무작위 6개 추출'}
                </Text>
                {fixedNumbers.length > 0 && (
                  <Text style={[styles.modalSubtitle, { color: '#059669', fontWeight: '800' }]}>
                    📌 고정수 포함: {fixedNumbers.join(', ')}
                  </Text>
                )}
              </View>
              <TouchableOpacity onPress={() => setIsGeneratedModalVisible(false)} style={styles.closeBtn}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.manualTopOptionBtn}
              onPress={() => {
                setIsGeneratedModalVisible(false);
                setManualSelectedNumbers([]);
                setIsManualModalVisible(true);
              }}
              activeOpacity={0.85}
            >
              <Text style={styles.manualTopOptionBtnText}>✏️ 직접 번호 생성 (수동 6자리 선택)</Text>
            </TouchableOpacity>

            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false}>
              {games.map((game, gIdx) => (
                <View key={`game-${gIdx}`} style={styles.gameCard}>
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{gameLabels[gIdx]}</Text>
                  </View>
                  <View style={styles.ballsRow}>
                    {game.map((num) => (
                      <View
                        key={`b-${num}`}
                        style={[styles.ball, { backgroundColor: getBallColor(num) }]}
                      >
                        <Text style={styles.ballText}>{num}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>

            <TouchableOpacity
              style={styles.recommendedOptionBtn}
              onPress={() => handleGenerateWithOptions('OPT_RECOMMENDED')}
              activeOpacity={0.85}
            >
              <Text style={styles.recommendedOptionBtnTitle}>✅ 추천 필터 (인기 패턴만 회피)</Text>
              <Text style={styles.recommendedOptionBtnSub}>
                생일숫자만·일정간격·4연속·용지 줄/대각선·과거 1·2·3등 조합 제외
              </Text>
            </TouchableOpacity>

            <View style={styles.threeOptionBtnRow}>
              <TouchableOpacity
                style={[styles.bottomOptionBtn, styles.strictOptionBtn]}
                onPress={() => handleGenerateWithOptions('OPT_STRICT')}
                activeOpacity={0.85}
              >
                <Text style={styles.bottomOptionBtnTitle}>📊 정밀 필터링</Text>
                <Text style={styles.bottomOptionBtnSub}>(인기패턴 회피 포함)</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.bottomOptionBtn, styles.wheelingOptionBtn]}
                onPress={() => handleGenerateWithOptions('OPT_WHEELING')}
                activeOpacity={0.85}
              >
                <Text style={styles.bottomOptionBtnTitle}>🎯 10수 휠링</Text>
                <Text style={styles.bottomOptionBtnSub}>(10수 압축 5게임)</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.bottomOptionBtn, styles.normalOptionBtn]}
                onPress={() => handleGenerateWithOptions('NORMAL')}
                activeOpacity={0.85}
              >
                <Text style={styles.bottomOptionBtnTitle}>🎲 기본추첨</Text>
                <Text style={styles.bottomOptionBtnSub}>(무작위 5세트)</Text>
              </TouchableOpacity>
            </View>

            {savedSets.length > 0 && (
              <TouchableOpacity style={styles.oppositeActionBtn} onPress={handleGenerateOpposite}>
                <Text style={styles.oppositeActionBtnText}>⚡ 저장된 번호 제외하고 '반대번호' 생성</Text>
              </TouchableOpacity>
            )}

            <View style={styles.modalFooterRow}>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveCurrentGames}>
                <Text style={styles.btnTextWhite}>💾 기기에 저장</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={() => setIsGeneratedModalVisible(false)}>
                <Text style={styles.btnTextWhite}>확인</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [모달 3] 저장한 번호 목록 모달 */}
      <Modal
        visible={isSavedModalVisible}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setIsSavedModalVisible(false)}
      >
        <SafeAreaView style={styles.fullScreenModalContainer}>
          <View style={styles.fullScreenModalHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.modalTitle}>📂 내가 저장한 번호 목록</Text>
              <View style={styles.savedModalCounterBadge}>
                <Text style={styles.savedModalCounterBadgeText}>총 {totalSavedGamesCount}개</Text>
              </View>
            </View>
            <TouchableOpacity onPress={() => setIsSavedModalVisible(false)} style={styles.closeBtn}>
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.modalSubtitle, { marginHorizontal: 16, marginBottom: 10 }]}>
            각 묶음의 구매 회차 결과로 대조 (🎯 회차 표시를 누르면 변경)
          </Text>

          <View style={[styles.exportButtonGroup, { marginHorizontal: 16 }]}>
            <TouchableOpacity style={styles.backupBtn} onPress={handleBackupData} activeOpacity={0.8}>
              <Text style={styles.backupBtnText}>📤 백업 보내기</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.restoreBtn}
              onPress={() => {
                setRestoreText('');
                setIsRestoreModalVisible(true);
              }}
              activeOpacity={0.8}
            >
              <Text style={styles.restoreBtnText}>📥 백업 복원</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.exportButtonGroup, { marginHorizontal: 16 }]}>
            <TouchableOpacity style={styles.exportPdfBtn} onPress={handleExportPDF} activeOpacity={0.8}>
              <Text style={styles.exportPdfBtnText}>📄 PDF</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.exportExcelBtn} onPress={handleExportExcel} activeOpacity={0.8}>
              <Text style={styles.exportExcelBtnText}>📊 엑셀</Text>
            </TouchableOpacity>
            {savedSets.length > 0 && (
              <TouchableOpacity style={styles.deleteAllSavedBtn} onPress={handleDeleteAllSavedSets} activeOpacity={0.8}>
                <Text style={styles.deleteAllSavedBtnText}>🗑️ 전체삭제</Text>
              </TouchableOpacity>
            )}
          </View>

          {savedSets.length > 0 && (
            <View style={{ marginHorizontal: 16 }}>
              <TouchableOpacity style={styles.oppositeBannerBtn} onPress={handleGenerateOpposite} activeOpacity={0.85}>
                <Text style={styles.oppositeBannerBtnTitle}>⚡ 저장 안 된 번호로만 뽑기</Text>
                <Text style={styles.oppositeBannerBtnSub}>[반대번호] 5세트 생성 ➔</Text>
              </TouchableOpacity>
            </View>
          )}

          {savedSets.length > 0 && (
            <View style={styles.savedViewToggleRow}>
              <TouchableOpacity
                style={[styles.savedViewToggleBtn, savedViewMode === 'ALL' && styles.savedViewToggleBtnActive]}
                onPress={() => changeSavedViewMode('ALL')}
                activeOpacity={0.8}
              >
                <Text style={[styles.savedViewToggleText, savedViewMode === 'ALL' && styles.savedViewToggleTextActive]}>
                  📦 전체 묶어 보기
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.savedViewToggleBtn, savedViewMode === 'DATE' && styles.savedViewToggleBtnActive]}
                onPress={() => changeSavedViewMode('DATE')}
                activeOpacity={0.8}
              >
                <Text style={[styles.savedViewToggleText, savedViewMode === 'DATE' && styles.savedViewToggleTextActive]}>
                  📅 일자별 보기
                </Text>
              </TouchableOpacity>
            </View>
          )}

          <ScrollView style={styles.fullScreenScroll} showsVerticalScrollIndicator={false}>
            {savedSets.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>저장된 로또 번호가 없습니다.</Text>
                <Text style={styles.emptySubText}>번호를 생성한 후 '기기에 저장'을 눌러보세요!</Text>
              </View>
            ) : savedViewMode === 'ALL' ? (
              // [신규] 📦 전체 묶어 보기: 저장 날짜와 상관없이 한 카드에 모두 표시
              <View style={styles.savedCard}>
                <View style={styles.savedCardHeader}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[styles.savedDate, { color: '#0f172a', fontWeight: '900' }]}>
                      📦 전체 저장 번호 {totalSavedGamesCount}게임 (최근 저장 순)
                    </Text>
                    <TouchableOpacity
                      style={styles.targetRoundBadge}
                      onPress={handleChangeAllTargetRound}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.targetRoundBadgeText}>🎯 전체 구매 회차 한 번에 바꾸기 ✎</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                {allSavedGamesFlat.map(({ item, g, gIdx }, idx) =>
                  renderSavedGameRow(item, g, gIdx, `${idx + 1}`, true)
                )}
              </View>
            ) : (
              savedSets.map((item) => {
                // [신규] 묶음마다 구매 회차 결과로 대조 (회차 미지정이면 최신 회차)
                const compareRound = item.targetRound || latestRound;
                const compareInfo = getLottoNumbersByRound(compareRound);
                const compareNumbers = compareInfo.isPending ? [] : compareInfo.numbers;
                const compareBonus = compareInfo.isPending ? null : compareInfo.bnusNo;
                return (
                <View key={item.id} style={styles.savedCard}>
                  <View style={styles.savedCardHeader}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={styles.savedDate}>📅 {item.date}</Text>
                      <TouchableOpacity
                        style={[styles.targetRoundBadge, !item.targetRound && styles.targetRoundBadgeUnset]}
                        onPress={() => handleChangeTargetRound(item)}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.targetRoundBadgeText, !item.targetRound && { color: '#b45309' }]}>
                          {item.targetRound
                            ? `🎯 제 ${item.targetRound}회용${compareInfo.isPending ? ' · 추첨 전' : ''} ✎`
                            : `🎯 회차 미지정 (최신 제${latestRound}회와 대조) ✎`}
                        </Text>
                      </TouchableOpacity>
                    </View>
                    <TouchableOpacity
                      onPress={() => {
                        Alert.alert('세트 삭제', '이 묶음의 번호를 모두 삭제하시겠습니까?', [
                          { text: '취소', style: 'cancel' },
                          {
                            text: '삭제',
                            style: 'destructive',
                            onPress: async () => {
                              const updated = savedSets.filter((s) => s.id !== item.id);
                              setSavedSets(updated);
                              await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
                            },
                          },
                        ]);
                      }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Text style={styles.delText}>묶음삭제</Text>
                    </TouchableOpacity>
                  </View>

                  {item.games.map((g, gIdx) =>
                    renderSavedGameRow(item, g, gIdx, item.games.length === 1 ? '수동' : gameLabels[gIdx], false)
                  )}
                </View>
                );
              })
            )}
          </ScrollView>

          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: '#e2e8f0' }}>
            <TouchableOpacity style={styles.confirmBtn} onPress={() => setIsSavedModalVisible(false)}>
              <Text style={styles.btnTextWhite}>닫기</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>

      {/* [모달 4] 10대 알고리즘 기반 단일 제외수 팝업 모달 */}
      <Modal
        visible={isExcludeModalVisible}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setIsExcludeModalVisible(false)}
      >
        <View style={styles.centerModalOverlay}>
          <View style={styles.excludePopupBox}>
            <View style={styles.excludeHeaderBox}>
              <Text style={styles.excludeHeaderTitle}>🚫 제외수 설정 (10대 알고리즘)</Text>
              <TouchableOpacity
                onPress={() => setIsExcludeModalVisible(false)}
                style={styles.excludeCloseTouch}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={styles.excludeCloseX}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.excludeCountBar}>
              <Text style={styles.excludeCountText}>
                제외수 <Text style={styles.excludeCountHighlight}>{excludedNumbers.length}개</Text> (권장 0~6) · 고정수{' '}
                <Text style={[styles.excludeCountHighlight, { color: '#059669' }]}>{fixedNumbers.length}개</Text> (최대 {MAX_FIXED_NUMBERS})
              </Text>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 490 }}>
              <View style={styles.smartFormulaPanel}>
                <TouchableOpacity
                  style={styles.smartAuto12Btn}
                  onPress={applySmart10AlgorithmSet}
                  activeOpacity={0.85}
                >
                  <Text style={styles.smartAuto12BtnTitle}>⚡ 종합 점수 상위 제외수 자동 설정 (최대 12개)</Text>
                  <Text style={styles.smartAuto12BtnSub}>
                    (미출현 + 과열 + 이웃수 + 추세 + 끝수·구간 점수 합산)
                  </Text>
                </TouchableOpacity>

                <View style={styles.honestNoteBox}>
                  <Text style={styles.honestNoteText}>
                    ※ 로또는 매주 새로 추첨해서 어떤 제외수도 당첨 확률을 바꾸지는 못해요. 아래 버튼으로 각 알고리즘의 과거 성적을 직접 확인해 보세요.
                  </Text>
                  <TouchableOpacity
                    style={styles.backtestOpenBtn}
                    onPress={() => {
                      setIsExcludeModalVisible(false);
                      setTimeout(() => {
                        setIsBacktestModalVisible(true);
                        if (!backtestData) runBacktest(backtestCount);
                      }, 350);
                    }}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.backtestOpenBtnText}>🧪 알고리즘 효과 검증 (과거 회차로 시험)</Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.algoSectionHeaderTitle}>
                  📋 10가지 제외 알고리즘 개별 실행 (터치 시 즉시 제외수 등록):
                </Text>

                <View style={styles.algoButtonsGrid}>
                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo1_LongCold, '① 장기 미출현 (30주↑)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>① 장기 미출현</Text>
                    <Text style={styles.algoGridBtnSub}>30주 이상 미출 ({analytics10.algo1_LongCold.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo2_ShortCold, '② 단기 미출현 (10주간 0회)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>② 단기 미출현</Text>
                    <Text style={styles.algoGridBtnSub}>최근 10주간 0회 ({analytics10.algo2_ShortCold.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo3_LowFreq, '③ 출현 빈도 저빈도 (30주 1회↓)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>③ 저출현 빈도</Text>
                    <Text style={styles.algoGridBtnSub}>30주 1회 이하 ({analytics10.algo3_LowFreq.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo4_Overheated, '④ 과다 출현 (5주3회↑/10주4회↑)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>④ 과다 출현수</Text>
                    <Text style={styles.algoGridBtnSub}>단기 과열수 ({analytics10.algo4_Overheated.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo5_Neighbor, '⑤ 직전 이웃수 (직전 번호 ±1)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>⑤ 직전 이웃수</Text>
                    <Text style={styles.algoGridBtnSub}>직전 번호 ±1 ({analytics10.algo5_Neighbor.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo6_Trend, '⑥ 최근 연속추세 (2연속 출현)')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>⑥ 최근 연속추세</Text>
                    <Text style={styles.algoGridBtnSub}>2주 연속 당첨 ({analytics10.algo6_Trend.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo7_SameEnd, '⑦ 끝수 과밀 편중')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>⑦ 끝수 과밀 편중</Text>
                    <Text style={styles.algoGridBtnSub}>직전 2개이상 끝수 ({analytics10.algo7_SameEnd.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo8_Section, '⑧ 구간 과밀 편중')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>⑧ 구간 과밀 편중</Text>
                    <Text style={styles.algoGridBtnSub}>직전 3개이상 구간 ({analytics10.algo8_Section.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.algoGridBtn}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo9_LastDraw, '⑨ 직전 회차 6개')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.algoGridBtnTitle}>⑨ 직전 회차 전체</Text>
                    <Text style={styles.algoGridBtnSub}>직전 당첨번호 6개 일괄</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.algoGridBtn, { borderColor: '#b91c1c', backgroundColor: '#fff1f2' }]}
                    onPress={() => handleApplySingleAlgorithm(analytics10.algo10_TopScores, '⑩ 종합 점수 상위')}
                    activeOpacity={0.75}
                  >
                    <Text style={[styles.algoGridBtnTitle, { color: '#9f1239' }]}>⑩ 종합 점수 상위</Text>
                    <Text style={[styles.algoGridBtnSub, { color: '#be123c' }]}>점수 상위 최대 12개 ({analytics10.algo10_TopScores.length}개)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.algoGridBtn, { width: '100%', borderColor: '#059669', backgroundColor: '#ecfdf5' }]}
                    onPress={applyPopularNumberReduction}
                    activeOpacity={0.75}
                  >
                    <Text style={[styles.algoGridBtnTitle, { color: '#047857' }]}>⑪ 인기 번호 줄이기 (추천)</Text>
                    <Text style={[styles.algoGridBtnSub, { color: '#059669' }]}>
                      7 + 생일에 많이 쓰는 1~12 중 무작위 4개 → 제외수 5개로 설정
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* [신규] 번호 선택 모드: 제외수 / 고정수 */}
              <View style={styles.pickModeRow}>
                <TouchableOpacity
                  style={[styles.pickModeBtn, ballPickMode === 'EXCLUDE' && styles.pickModeBtnExcludeActive]}
                  onPress={() => setBallPickMode('EXCLUDE')}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.pickModeBtnText, ballPickMode === 'EXCLUDE' && styles.pickModeBtnTextActive]}>
                    🚫 제외수 고르기
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.pickModeBtn, ballPickMode === 'FIXED' && styles.pickModeBtnFixedActive]}
                  onPress={() => setBallPickMode('FIXED')}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.pickModeBtnText, ballPickMode === 'FIXED' && styles.pickModeBtnTextActive]}>
                    📌 고정수 고르기
                  </Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.pickModeGuide}>
                {ballPickMode === 'FIXED'
                  ? `고정수는 생성되는 모든 게임에 반드시 들어갑니다. (최대 ${MAX_FIXED_NUMBERS}개)`
                  : '제외수는 번호 생성에서 빠집니다.'}
                {fixedNumbers.length > 0 ? `  현재 고정수: ${fixedNumbers.join(', ')}` : ''}
              </Text>

              <View style={styles.excludeBallWrapper}>
                {allNumbers.map((num) => {
                  const isExcluded = excludedNumbers.includes(num);
                  const isFixed = fixedNumbers.includes(num);

                  return (
                    <TouchableOpacity
                      key={`ex-ball-${num}`}
                      style={[
                        styles.standardLottoBall,
                        { backgroundColor: getBallColor(num) },
                        isExcluded && styles.standardLottoBallExcluded,
                        isFixed && styles.fixedLottoBall,
                      ]}
                      onPress={() => toggleExcludeNumber(num)}
                      activeOpacity={0.7}
                    >
                      <Text
                        style={[
                          styles.standardLottoBallText,
                          isExcluded && styles.standardLottoBallTextExcluded,
                        ]}
                      >
                        {num}
                      </Text>

                      {isExcluded && (
                        <View style={styles.ballStrikeBadge}>
                          <Text style={styles.ballStrikeX}>✕</Text>
                        </View>
                      )}
                      {isFixed && (
                        <View style={styles.fixedBadge}>
                          <Text style={styles.fixedBadgeText}>📌</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <View style={styles.excludePopupBtnRow}>
              <TouchableOpacity
                style={styles.excludeConfirmOrangeBtn}
                onPress={() => setIsExcludeModalVisible(false)}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>확인</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.excludeInvertPurpleBtn}
                onPress={handleInvertExcludeNumbers}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>🔄 반전선택</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.excludeResetBlueBtn}
                onPress={() => {
                  if (ballPickMode === 'FIXED') setFixedNumbers([]);
                  else setExcludedNumbers([]);
                }}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>{ballPickMode === 'FIXED' ? '고정 해제' : '전체해제'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [모달 5] 직접 번호 생성 모달 */}
      <Modal
        visible={isManualModalVisible}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setIsManualModalVisible(false)}
      >
        <View style={styles.centerModalOverlay}>
          <View style={styles.excludePopupBox}>
            <View style={[styles.excludeHeaderBox, { backgroundColor: '#0f172a' }]}>
              <Text style={[styles.excludeHeaderTitle, { color: '#ffffff' }]}>직접 번호 생성</Text>
              <TouchableOpacity
                onPress={() => setIsManualModalVisible(false)}
                style={styles.excludeCloseTouch}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={[styles.excludeCloseX, { color: '#ffffff' }]}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.manualSelectionBar}>
              <Text style={styles.manualSelectionBarTitle}>
                선택된 번호 ({manualSelectedNumbers.length}/6):
              </Text>
              <View style={styles.manualMiniBallsPreview}>
                {manualSelectedNumbers.length === 0 ? (
                  <Text style={styles.manualPlaceholderText}>번호 6개를 터치하여 선택해주세요</Text>
                ) : (
                  manualSelectedNumbers.map((num) => (
                    <View key={`sel-${num}`} style={[styles.manualSelectedMiniBall, { backgroundColor: getBallColor(num) }]}>
                      <Text style={styles.manualSelectedMiniBallText}>{num}</Text>
                    </View>
                  ))
                )}
              </View>
            </View>

            <View style={styles.excludeBallWrapper}>
              {allNumbers.map((num) => {
                const isSelected = manualSelectedNumbers.includes(num);
                return (
                  <TouchableOpacity
                    key={`manual-${num}`}
                    style={[
                      styles.standardLottoBall,
                      { backgroundColor: getBallColor(num) },
                      isSelected && styles.manualLottoBallSelected,
                    ]}
                    onPress={() => toggleManualNumber(num)}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.standardLottoBallText}>{num}</Text>
                    {isSelected && (
                      <View style={styles.manualSelectedBadge}>
                        <Text style={styles.manualSelectedBadgeCheck}>✓</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.excludePopupBtnRow}>
              <TouchableOpacity
                style={[styles.excludeConfirmOrangeBtn, { backgroundColor: '#059669' }]}
                onPress={handleSaveManualNumbers}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>번호 저장하기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.excludeResetBlueBtn, { backgroundColor: '#64748b' }]}
                onPress={() => setManualSelectedNumbers([])}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>초기화</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [모달 5-2] 최신 당첨번호 수동 등록 및 회차 삭제 모달 */}
      <Modal
        visible={isManualWinningModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => {
          setIsManualWinningModalVisible(false);
          setInputWinningBalls([]);
          setInputBonusBall(null);
        }}
      >
        <View style={styles.centerModalOverlay}>
          <View style={[styles.excludePopupBox, { maxHeight: '92%' }]}>
            <View style={[styles.excludeHeaderBox, { backgroundColor: '#1e3a8a' }]}>
              <Text style={[styles.excludeHeaderTitle, { color: '#ffffff' }]}>✏️ 당첨번호 수동 관리</Text>
              <TouchableOpacity
                onPress={() => {
                  setIsManualWinningModalVisible(false);
                  setInputWinningBalls([]);
                  setInputBonusBall(null);
                }}
                style={styles.excludeCloseTouch}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={[styles.excludeCloseX, { color: '#ffffff' }]}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.manualWinningInputForm}>
              <View style={styles.manualWinningInputRow}>
                <Text style={styles.manualWinningInputLabel}>회차:</Text>
                <TextInput
                  style={styles.manualWinningTextInput}
                  value={inputWinningRound}
                  onChangeText={handleWinningRoundChange}
                  keyboardType="number-pad"
                  placeholder="예: 1249"
                />
                <Text style={[styles.manualWinningInputLabel, { marginLeft: 10 }]}>일자:</Text>
                <TextInput
                  style={[styles.manualWinningTextInput, { flex: 1.5 }]}
                  value={inputWinningDate}
                  onChangeText={setInputWinningDate}
                  placeholder="YYYY-MM-DD"
                />
              </View>

              <View style={styles.manualWinningSelectionDisplay}>
                <Text style={styles.manualWinningSelectionTitle}>
                  당첨번호 6개 + 보너스 1개 선택:
                </Text>
                <View style={styles.manualWinningBallsPreviewRow}>
                  {inputWinningBalls.map((n) => (
                    <View key={`in-win-${n}`} style={[styles.manualSelectedMiniBall, { backgroundColor: getBallColor(n) }]}>
                      <Text style={styles.manualSelectedMiniBallText}>{n}</Text>
                    </View>
                  ))}
                  {Array.from({ length: 6 - inputWinningBalls.length }).map((_, i) => (
                    <View key={`empty-win-${i}`} style={styles.manualEmptyBallSlot}>
                      <Text style={styles.manualEmptyBallText}>?</Text>
                    </View>
                  ))}
                  <Text style={styles.manualWinningPlusText}>+</Text>
                  {inputBonusBall ? (
                    <View style={[styles.manualSelectedMiniBall, { backgroundColor: getBallColor(inputBonusBall) }]}>
                      <Text style={styles.manualSelectedMiniBallText}>{inputBonusBall}</Text>
                    </View>
                  ) : (
                    <View style={[styles.manualEmptyBallSlot, { borderColor: '#f59e0b' }]}>
                      <Text style={[styles.manualEmptyBallText, { color: '#f59e0b' }]}>B</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.manualWinningGuideSub}>
                  * 1~6번째 터치: 당첨번호 / 7번째 터치: 보너스 번호
                </Text>
              </View>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 280 }}>
              <View style={styles.excludeBallWrapper}>
                {allNumbers.map((num) => {
                  const isMain = inputWinningBalls.includes(num);
                  const isBonus = inputBonusBall === num;

                  return (
                    <TouchableOpacity
                      key={`manual-win-ball-${num}`}
                      style={[
                        styles.standardLottoBall,
                        { backgroundColor: getBallColor(num) },
                        (isMain || isBonus) && styles.manualLottoBallSelected,
                      ]}
                      onPress={() => toggleInputWinningBall(num)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.standardLottoBallText}>{num}</Text>
                      {isMain && (
                        <View style={styles.manualSelectedBadge}>
                          <Text style={styles.manualSelectedBadgeCheck}>✓</Text>
                        </View>
                      )}
                      {isBonus && (
                        <View style={[styles.manualSelectedBadge, { backgroundColor: '#f59e0b' }]}>
                          <Text style={styles.manualSelectedBadgeCheck}>B</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <View style={styles.excludePopupBtnRow}>
              <TouchableOpacity
                style={[styles.excludeConfirmOrangeBtn, { backgroundColor: '#1d4ed8' }]}
                onPress={handleSaveManualWinningRound}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>저장/반영</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.excludeConfirmOrangeBtn, { backgroundColor: '#dc2626' }]}
                onPress={handleDeleteManualWinningRound}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>회차삭제</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.excludeResetBlueBtn, { backgroundColor: '#64748b' }]}
                onPress={() => {
                  setInputWinningBalls([]);
                  setInputBonusBall(null);
                }}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>초기화</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [모달 6] 전회차 당첨결과 모달 (전체화면) */}
      <Modal
        visible={isWinningModalVisible}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setIsWinningModalVisible(false)}
      >
        <SafeAreaView style={styles.fullScreenModalContainer}>
          <View style={styles.fullScreenModalHeader}>
            <View>
              <Text style={styles.modalTitle}>🎉 당첨번호 조회 (공식 15줄)</Text>
              <Text style={styles.modalSubtitle}>실시간 자동 폴백 & 로컬 캐싱 지원</Text>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <TouchableOpacity
                style={styles.manualWinningTopBtn}
                onPress={openManualWinningModal}
                activeOpacity={0.8}
              >
                <Text style={styles.manualWinningTopBtnText}>✏️ 수동</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.naverTopIntegratedBtn}
                onPress={() => openInNaverSearch(winningTopRound)}
                activeOpacity={0.8}
              >
                <Text style={styles.naverTopIntegratedBtnText}>📍 판매점</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.headerRefreshBtn}
                onPress={handleRefreshLatestRound}
                disabled={isRefreshing}
              >
                {isRefreshing ? (
                  <ActivityIndicator size="small" color="#2563eb" />
                ) : (
                  <Text style={styles.headerRefreshText}>🔄 갱신</Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity onPress={() => setIsWinningModalVisible(false)} style={styles.closeBtn}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[styles.searchRow, { marginHorizontal: 16 }]}>
            <TextInput
              style={styles.searchInput}
              placeholder="기준 회차 입력 (예: 1160, 1000)"
              keyboardType="number-pad"
              value={searchRoundInput}
              onChangeText={setSearchRoundInput}
              onSubmitEditing={handleSearchWinningRound}
            />
            <TouchableOpacity style={styles.searchBtn} onPress={handleSearchWinningRound}>
              <Text style={styles.btnTextWhite}>이동</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.roundBar, { marginHorizontal: 16 }]}>
            <TouchableOpacity
              onPress={() => setWinningTopRound((prev) => Math.max(15, prev - 15))}
              disabled={bottomRound <= 1}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={[styles.roundBtnText, bottomRound <= 1 && styles.disabledText]}>
                ◀ 이전 15회
              </Text>
            </TouchableOpacity>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text style={styles.currentRoundText}>
                제 {winningTopRound}회 ~ {bottomRound}회
              </Text>
              {isLoadingWinningRounds && <ActivityIndicator size="small" color="#2563eb" />}
            </View>
            <TouchableOpacity
              onPress={() => setWinningTopRound((prev) => Math.min(latestRound, prev + 15))}
              disabled={winningTopRound >= latestRound}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={[styles.roundBtnText, winningTopRound >= latestRound && styles.disabledText]}>
                다음 15회 ▶
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.fullScreenScroll} showsVerticalScrollIndicator={true}>
            {displayed15Rounds.map((r) => {
              const roundData = getLottoNumbersByRound(r);

              return (
                <View key={`round-card-${r}`} style={styles.roundItemCard}>
                  <View style={styles.roundItemTopRow}>
                    <View style={styles.roundItemInfo}>
                      <Text style={styles.roundNumberBadge}>제 {r} 회</Text>
                      <Text style={styles.roundItemDateText}>{roundData.drwNoDate}</Text>
                      {roundData.isPending && (
                        <Text style={{ fontSize: 10, color: '#f59e0b', fontWeight: 'bold' }}>
                          (동기화 중...)
                        </Text>
                      )}
                    </View>
                    <View style={styles.roundItemActionsRow}>
                      <TouchableOpacity
                        style={styles.analysisSmallBtn}
                        onPress={() => {
                          if (roundData.isPending) {
                            Alert.alert('알림', '공식 당첨번호를 불러오는 중입니다. 잠시 후 다시 터치해 주세요.');
                            return;
                          }
                          const analysisResult = calculateNumbersAnalysis(
                            roundData.numbers,
                            r,
                            `제 ${r}회 당첨번호 정밀 분석`,
                            r > 1
                              ? `제${r}회 제외 · 직전 제${r - 1}회까지 누적 기준 비교`
                              : `제1회 첫 추첨 공식 당첨결과 심층 분석`,
                            roundData.bnusNo,
                            'WINNING',
                            r
                          );
                          setAnalysisTargetData(analysisResult);
                          setIsAnalysisModalVisible(true);
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={styles.analysisSmallBtnText}>📊 정밀분석</Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  <View style={styles.miniBallsRow}>
                    {(roundData.isPending ? PENDING_BALL_SLOTS : roundData.numbers).map((n, idx) => (
                      <View
                        key={`wb-${r}-${idx}`}
                        style={[
                          styles.listMiniBall,
                          { backgroundColor: roundData.isPending ? '#cbd5e1' : getBallColor(n) },
                        ]}
                      >
                        <Text style={styles.listMiniBallText}>{roundData.isPending ? '?' : n}</Text>
                      </View>
                    ))}
                    <Text style={styles.miniPlusSign}>+</Text>
                    <View
                      style={[
                        styles.listMiniBall,
                        { backgroundColor: roundData.isPending ? '#cbd5e1' : getBallColor(roundData.bnusNo) },
                      ]}
                    >
                      <Text style={styles.listMiniBallText}>{roundData.isPending ? '?' : roundData.bnusNo}</Text>
                    </View>
                  </View>
                </View>
              );
            })}
          </ScrollView>

          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: '#e2e8f0' }}>
            <TouchableOpacity style={styles.confirmBtn} onPress={() => setIsWinningModalVisible(false)}>
              <Text style={styles.btnTextWhite}>닫기</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>

      {/* [모달 7] 정밀 분석 대시보드 */}
      <Modal
        visible={isAnalysisModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsAnalysisModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.bottomModalContainer, { maxHeight: '92%' }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.modalTitle} numberOfLines={1}>
                  {analysisTargetData?.titleText || '📊 로또 번호 정밀 분석'}
                </Text>
                <Text style={styles.modalSubtitle} numberOfLines={1}>
                  {analysisTargetData?.subText}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setIsAnalysisModalVisible(false)} style={styles.closeBtn}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            {analysisTargetData?.sourceType === 'WINNING' && (
              <View style={styles.analysisNavSubBar}>
                <TouchableOpacity
                  style={[
                    styles.analysisNavBtn,
                    analysisTargetData.sourceIndex <= 1 && styles.analysisNavBtnDisabled,
                  ]}
                  onPress={() => navigateWinningAnalysis(analysisTargetData.sourceIndex - 1)}
                  disabled={analysisTargetData.sourceIndex <= 1}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  activeOpacity={0.7}
                >
                  <Text
                    style={[
                      styles.analysisNavBtnText,
                      analysisTargetData.sourceIndex <= 1 && styles.analysisNavBtnTextDisabled,
                    ]}
                  >
                    ◀ 이전회차
                  </Text>
                </TouchableOpacity>

                <View style={styles.analysisNavCenterInfo}>
                  <Text style={styles.analysisNavRoundBadge}>
                    제 {analysisTargetData.sourceIndex} 회차
                  </Text>
                </View>

                <TouchableOpacity
                  style={[
                    styles.analysisNavBtn,
                    analysisTargetData.sourceIndex >= latestRound && styles.analysisNavBtnDisabled,
                  ]}
                  onPress={() => navigateWinningAnalysis(analysisTargetData.sourceIndex + 1)}
                  disabled={analysisTargetData.sourceIndex >= latestRound}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  activeOpacity={0.7}
                >
                  <Text
                    style={[
                      styles.analysisNavBtnText,
                      analysisTargetData.sourceIndex >= latestRound && styles.analysisNavBtnTextDisabled,
                    ]}
                  >
                    다음회차 ▶
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {analysisTargetData?.sourceType === 'SAVED' && (
              <View style={styles.analysisNavSubBar}>
                <TouchableOpacity
                  style={[
                    styles.analysisNavBtn,
                    analysisTargetData.sourceIndex <= 0 && styles.analysisNavBtnDisabled,
                  ]}
                  onPress={() => navigateSavedAnalysis(analysisTargetData.sourceIndex - 1)}
                  disabled={analysisTargetData.sourceIndex <= 0}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  activeOpacity={0.7}
                >
                  <Text
                    style={[
                      styles.analysisNavBtnText,
                      analysisTargetData.sourceIndex <= 0 && styles.analysisNavBtnTextDisabled,
                    ]}
                  >
                    ◀ 이전 번호
                  </Text>
                </TouchableOpacity>

                <View style={styles.analysisNavCenterInfo}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={styles.analysisNavRoundBadge}>
                      {analysisTargetData.sourceIndex + 1} / {getFlatSavedGames().length}
                    </Text>

                    <TouchableOpacity
                      style={styles.optimizeAffinBtn}
                      onPress={() => {
                        const flatList = getFlatSavedGames();
                        const currentItem = flatList[analysisTargetData.sourceIndex];
                        if (currentItem) {
                          handleOptimizeSavedGameCompatibility(currentItem.id, currentItem.gIdx);
                        }
                      }}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.optimizeAffinBtnText}>⚡ 궁합대체</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.analysisDeleteBtn}
                      onPress={() => handleDeleteGameFromAnalysis(analysisTargetData.sourceIndex)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.analysisDeleteBtnText}>🗑️ 삭제</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[
                    styles.analysisNavBtn,
                    analysisTargetData.sourceIndex >= getFlatSavedGames().length - 1 && styles.analysisNavBtnDisabled,
                  ]}
                  onPress={() => navigateSavedAnalysis(analysisTargetData.sourceIndex + 1)}
                  disabled={analysisTargetData.sourceIndex >= getFlatSavedGames().length - 1}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  activeOpacity={0.7}
                >
                  <Text
                    style={[
                      styles.analysisNavBtnText,
                      analysisTargetData.sourceIndex >= getFlatSavedGames().length - 1 && styles.analysisNavBtnTextDisabled,
                    ]}
                  >
                    다음 번호 ▶
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {analysisTargetData && (
              <ScrollView showsVerticalScrollIndicator={false} style={{ marginBottom: 10 }}>
                {/* 1. 번호 볼 바 */}
                <View style={styles.analysisBallsCard}>
                  <View style={styles.analysisBallsRow}>
                    {analysisTargetData.numbers.map((n) => (
                      <View key={`an-b-${n}`} style={[styles.analysisBall, { backgroundColor: getBallColor(n) }]}>
                        <Text style={styles.analysisBallText}>{n}</Text>
                      </View>
                    ))}
                    {analysisTargetData.bonusNum && (
                      <>
                        <Text style={styles.analysisPlus}>+</Text>
                        <View style={[styles.analysisBall, { backgroundColor: getBallColor(analysisTargetData.bonusNum) }]}>
                          <Text style={styles.analysisBallText}>{analysisTargetData.bonusNum}</Text>
                        </View>
                      </>
                    )}
                  </View>
                </View>

                {/* [당첨번호 전용 섹션] 직전 회차(N-1회) 대비 당첨 흐름 비교 카드 */}
                {analysisTargetData.sourceType === 'WINNING' && (
                  <View style={styles.prevRoundCompareCard}>
                    <View style={styles.prevRoundCompareHeader}>
                      <Text style={styles.prevRoundCompareTitle}>
                        🔄 직전 회차 대비 당첨 흐름 비교
                      </Text>
                      {analysisTargetData.prevRoundComparison && (
                        <Text style={styles.prevRoundCompareSubDate}>
                          제{analysisTargetData.prevRoundComparison.prevRoundNo}회 ({analysisTargetData.prevRoundComparison.prevDate}) ➔ 제{analysisTargetData.sourceIndex}회
                        </Text>
                      )}
                    </View>

                    {analysisTargetData.prevRoundComparison ? (
                      <>
                        <View style={styles.prevRoundBallsBox}>
                          <Text style={styles.prevRoundBallsLabel}>
                            직전 제{analysisTargetData.prevRoundComparison.prevRoundNo}회 번호:
                          </Text>
                          <View style={styles.prevRoundBallsRow}>
                            {analysisTargetData.prevRoundComparison.prevNumbers.map((pn) => {
                              const isCarry = analysisTargetData.prevRoundComparison.carryOverNumbers.includes(pn);
                              return (
                                <View
                                  key={`prev-b-${pn}`}
                                  style={[
                                    styles.prevMiniBall,
                                    { backgroundColor: getBallColor(pn) },
                                    isCarry && styles.prevCarryHighlight,
                                  ]}
                                >
                                  <Text style={styles.prevMiniBallText}>{pn}</Text>
                                </View>
                              );
                            })}
                            {analysisTargetData.prevRoundComparison.prevBonus && (
                              <>
                                <Text style={styles.prevPlusText}>+</Text>
                                <View
                                  style={[
                                    styles.prevMiniBall,
                                    { backgroundColor: getBallColor(analysisTargetData.prevRoundComparison.prevBonus) },
                                    analysisTargetData.prevRoundComparison.bonusPromoted && styles.prevCarryHighlight,
                                  ]}
                                >
                                  <Text style={styles.prevMiniBallText}>
                                    {analysisTargetData.prevRoundComparison.prevBonus}
                                  </Text>
                                </View>
                              </>
                            )}
                          </View>
                        </View>

                        <View style={styles.prevCompareGrid}>
                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>이월수 (직전 동일번호)</Text>
                            <Text style={[styles.prevCompareItemVal, { color: '#dc2626' }]}>
                              {analysisTargetData.prevRoundComparison.carryOverNumbers.length > 0
                                ? `${analysisTargetData.prevRoundComparison.carryOverNumbers.join(', ')} (${analysisTargetData.prevRoundComparison.carryOverNumbers.length}개)`
                                : '없음 (0개)'}
                            </Text>
                            {analysisTargetData.prevRoundComparison.bonusPromoted && (
                              <Text style={styles.prevBonusPromoTag}>
                                ★ 직전 보너스({analysisTargetData.prevRoundComparison.prevBonus}번) 당첨 승격
                              </Text>
                            )}
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>이웃수 (직전 번호 ±1)</Text>
                            <Text style={[styles.prevCompareItemVal, { color: '#2563eb' }]}>
                              {analysisTargetData.prevRoundComparison.neighborHits.length > 0
                                ? `${analysisTargetData.prevRoundComparison.neighborHits.join(', ')} (${analysisTargetData.prevRoundComparison.neighborHits.length}개)`
                                : '없음 (0개)'}
                            </Text>
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>번호 총합 증감</Text>
                            <Text style={styles.prevCompareItemVal}>
                              {analysisTargetData.prevRoundComparison.prevSum} ➔ {analysisTargetData.sum}{' '}
                              <Text
                                style={{
                                  color:
                                    analysisTargetData.prevRoundComparison.sumDiff > 0
                                      ? '#dc2626'
                                      : analysisTargetData.prevRoundComparison.sumDiff < 0
                                      ? '#0284c7'
                                      : '#475569',
                                }}
                              >
                                ({analysisTargetData.prevRoundComparison.sumDiff > 0
                                  ? `+${analysisTargetData.prevRoundComparison.sumDiff} ▲`
                                  : analysisTargetData.prevRoundComparison.sumDiff < 0
                                  ? `${analysisTargetData.prevRoundComparison.sumDiff} ▼`
                                  : '변동없음'})
                              </Text>
                            </Text>
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>홀짝 / 고저 변화</Text>
                            <Text style={styles.prevCompareItemVal}>
                              홀짝 {analysisTargetData.prevRoundComparison.prevOdd}:{analysisTargetData.prevRoundComparison.prevEven} ➔{' '}
                              <Text style={{ color: '#059669' }}>
                                {analysisTargetData.oddCount}:{analysisTargetData.evenCount}
                              </Text>
                            </Text>
                            <Text style={styles.prevCompareItemSub}>
                              고저 {analysisTargetData.prevRoundComparison.prevLow}:{analysisTargetData.prevRoundComparison.prevHigh} ➔ {analysisTargetData.lowCount}:{analysisTargetData.highCount}
                            </Text>
                          </View>
                        </View>
                      </>
                    ) : (
                      <Text style={styles.prevRoundEmptyNotice}>
                        제1회차는 직전 회차 데이터가 존재하지 않습니다.
                      </Text>
                    )}
                  </View>
                )}

                {/* [신규 · 저장번호 전용] 구매 회차 당첨번호와 흐름 비교 카드 */}
                {analysisTargetData.sourceType === 'SAVED' && analysisTargetData.savedComparison && (
                  <View style={styles.prevRoundCompareCard}>
                    <View style={styles.prevRoundCompareHeader}>
                      <Text style={styles.prevRoundCompareTitle}>🎯 구매 회차 당첨번호와 흐름 비교</Text>
                      {!analysisTargetData.savedComparison.unavailable && (
                        <Text style={styles.prevRoundCompareSubDate}>
                          내 번호 ➔ 제{analysisTargetData.savedComparison.compareRound}회 (
                          {analysisTargetData.savedComparison.winDate}) · 결과:{' '}
                          {analysisTargetData.savedComparison.result.rank}
                        </Text>
                      )}
                      {analysisTargetData.savedComparison.fallbackNote && (
                        <Text style={styles.savedCompareFallbackNote}>
                          ⏳ {analysisTargetData.savedComparison.fallbackNote}
                        </Text>
                      )}
                    </View>

                    {analysisTargetData.savedComparison.unavailable ? (
                      <Text style={styles.prevRoundEmptyNotice}>
                        제{analysisTargetData.savedComparison.compareRound}회 당첨번호를 아직 불러오지 못했습니다.
                      </Text>
                    ) : (
                      <>
                        <View style={styles.prevRoundBallsBox}>
                          <Text style={styles.prevRoundBallsLabel}>
                            제{analysisTargetData.savedComparison.compareRound}회 당첨번호:
                          </Text>
                          <View style={styles.prevRoundBallsRow}>
                            {analysisTargetData.savedComparison.winNumbers.map((wn) => {
                              const isMatch = analysisTargetData.savedComparison.matchedNumbers.includes(wn);
                              return (
                                <View
                                  key={`saved-win-b-${wn}`}
                                  style={[
                                    styles.prevMiniBall,
                                    { backgroundColor: getBallColor(wn) },
                                    isMatch && styles.prevCarryHighlight,
                                  ]}
                                >
                                  <Text style={styles.prevMiniBallText}>{wn}</Text>
                                </View>
                              );
                            })}
                            {analysisTargetData.savedComparison.winBonus && (
                              <>
                                <Text style={styles.prevPlusText}>+</Text>
                                <View
                                  style={[
                                    styles.prevMiniBall,
                                    { backgroundColor: getBallColor(analysisTargetData.savedComparison.winBonus) },
                                    analysisTargetData.savedComparison.bonusMatched && styles.prevCarryHighlight,
                                  ]}
                                >
                                  <Text style={styles.prevMiniBallText}>
                                    {analysisTargetData.savedComparison.winBonus}
                                  </Text>
                                </View>
                              </>
                            )}
                          </View>
                        </View>

                        <View style={styles.prevCompareGrid}>
                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>일치 번호</Text>
                            <Text style={[styles.prevCompareItemVal, { color: '#dc2626' }]}>
                              {analysisTargetData.savedComparison.matchedNumbers.length > 0
                                ? `${analysisTargetData.savedComparison.matchedNumbers.join(', ')} (${analysisTargetData.savedComparison.matchedNumbers.length}개)`
                                : '없음 (0개)'}
                            </Text>
                            {analysisTargetData.savedComparison.bonusMatched && (
                              <Text style={styles.prevBonusPromoTag}>
                                ★ 보너스({analysisTargetData.savedComparison.winBonus}번) 일치
                              </Text>
                            )}
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>이웃수 (당첨번호 ±1)</Text>
                            <Text style={[styles.prevCompareItemVal, { color: '#2563eb' }]}>
                              {analysisTargetData.savedComparison.neighborHits.length > 0
                                ? `${analysisTargetData.savedComparison.neighborHits.join(', ')} (${analysisTargetData.savedComparison.neighborHits.length}개)`
                                : '없음 (0개)'}
                            </Text>
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>번호 총합 비교</Text>
                            <Text style={styles.prevCompareItemVal}>
                              {analysisTargetData.sum} ➔ {analysisTargetData.savedComparison.winSum}{' '}
                              <Text
                                style={{
                                  color:
                                    analysisTargetData.savedComparison.sumDiff > 0
                                      ? '#dc2626'
                                      : analysisTargetData.savedComparison.sumDiff < 0
                                      ? '#0284c7'
                                      : '#475569',
                                }}
                              >
                                ({analysisTargetData.savedComparison.sumDiff > 0
                                  ? `+${analysisTargetData.savedComparison.sumDiff} ▲`
                                  : analysisTargetData.savedComparison.sumDiff < 0
                                  ? `${analysisTargetData.savedComparison.sumDiff} ▼`
                                  : '같음'})
                              </Text>
                            </Text>
                          </View>

                          <View style={styles.prevCompareItem}>
                            <Text style={styles.prevCompareItemLabel}>홀짝 / 고저 비교</Text>
                            <Text style={styles.prevCompareItemVal}>
                              홀짝 {analysisTargetData.oddCount}:{analysisTargetData.evenCount} ➔{' '}
                              <Text style={{ color: '#059669' }}>
                                {analysisTargetData.savedComparison.winOdd}:{analysisTargetData.savedComparison.winEven}
                              </Text>
                            </Text>
                            <Text style={styles.prevCompareItemSub}>
                              고저 {analysisTargetData.lowCount}:{analysisTargetData.highCount} ➔{' '}
                              {analysisTargetData.savedComparison.winLow}:{analysisTargetData.savedComparison.winHigh}
                            </Text>
                          </View>
                        </View>
                      </>
                    )}
                  </View>
                )}

                {/* 2. 로또 용지 마킹 패턴표 */}
                <View style={styles.analysisSectionCard}>
                  <View style={styles.slipCardHeader}>
                    <Text style={styles.analysisSectionTitle}>
                      📋 로또 용지 마킹 패턴표 (7×7 SLIP)
                    </Text>
                    <Text style={styles.slipSubDesc}>
                      {analysisTargetData.sourceType === 'WINNING'
                        ? `제${analysisTargetData.sourceIndex}회 마킹 번호와 직전 1~3회차 이동 경로 오버레이 비교`
                        : `저장 번호 6개와 최신 제${latestRound}회 기준 직전 3주 당첨번호 비교`}
                    </Text>
                  </View>

                  <View style={styles.patternToggleControlRow}>
                    <Text style={styles.patternToggleControlLabel}>
                      {analysisTargetData.sourceType === 'WINNING' ? '이전회차:' : '주차비교:'}
                    </Text>

                    <TouchableOpacity
                      style={[styles.patternToggleBtn, showPatternThisWeek && styles.patternToggleBtn1Active]}
                      onPress={() => setShowPatternThisWeek((prev) => !prev)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.patternToggleBtnText, showPatternThisWeek && styles.patternToggleBtnTextActive]}>
                        🔴 {analysisTargetData.sourceType === 'WINNING' ? '직전(1회전)' : '이번주'} {showPatternThisWeek ? 'ON' : 'OFF'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.patternToggleBtn, showPattern1WeekAgo && styles.patternToggleBtn2Active]}
                      onPress={() => setShowPattern1WeekAgo((prev) => !prev)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.patternToggleBtnText, showPattern1WeekAgo && styles.patternToggleBtnTextActive]}>
                        🔵 {analysisTargetData.sourceType === 'WINNING' ? '2회 전' : '1주 전'} {showPattern1WeekAgo ? 'ON' : 'OFF'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.patternToggleBtn, showPattern2WeeksAgo && styles.patternToggleBtn3Active]}
                      onPress={() => setShowPattern2WeeksAgo((prev) => !prev)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.patternToggleBtnText, showPattern2WeeksAgo && styles.patternToggleBtnTextActive]}>
                        🟢 {analysisTargetData.sourceType === 'WINNING' ? '3회 전' : '2주 전'} {showPattern2WeeksAgo ? 'ON' : 'OFF'}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.slipGridBox}>
                    {Array.from({ length: 7 }, (_, rIdx) => (
                      <View key={`slip-row-${rIdx}`} style={styles.slipGridRow}>
                        {Array.from({ length: 7 }, (_, cIdx) => {
                          const num = rIdx * 7 + cIdx + 1;
                          if (num > 45) {
                            return <View key={`slip-empty-${num}`} style={styles.slipCellEmpty} />;
                          }

                          const isHit = analysisTargetData.numbers.includes(num);

                          const hitSlot1 = showPatternThisWeek && analysisTargetData.numbersCompareSlot1?.includes(num);
                          const hitSlot2 = showPattern1WeekAgo && analysisTargetData.numbersCompareSlot2?.includes(num);
                          const hitSlot3 = showPattern2WeeksAgo && analysisTargetData.numbersCompareSlot3?.includes(num);

                          return (
                            <View
                              key={`slip-cell-${num}`}
                              style={[
                                styles.slipCell,
                                isHit && styles.slipCellMarked,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.slipCellText,
                                  isHit && styles.slipCellTextMarked,
                                ]}
                              >
                                {num}
                              </Text>

                              {isHit && <View style={styles.slipCheckBar} />}

                              <View style={styles.overlayDotContainer}>
                                {hitSlot1 && <View style={styles.overlayDotRed} />}
                                {hitSlot2 && <View style={styles.overlayDotBlue} />}
                                {hitSlot3 && <View style={styles.overlayDotGreen} />}
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    ))}
                  </View>

                  <View style={styles.slipStatsPanel}>
                    <View style={styles.slipStatRow}>
                      <Text style={styles.slipStatLabel}>가로줄(1~7행) 출현 분포:</Text>
                      <Text style={styles.slipStatValue}>
                        {analysisTargetData.rowCounts.map((cnt, i) => `${i + 1}행:${cnt}`).join(' | ')}
                      </Text>
                    </View>
                    <View style={styles.slipStatRow}>
                      <Text style={styles.slipStatLabel}>세로줄(1~7열) 출현 분포:</Text>
                      <Text style={styles.slipStatValue}>
                        {analysisTargetData.colCounts.map((cnt, i) => `${i + 1}열:${cnt}`).join(' | ')}
                      </Text>
                    </View>
                    <View style={styles.slipBadgeRow}>
                      <View style={styles.slipDeadBadge}>
                        <Text style={styles.slipDeadBadgeText}>
                          가로 멸(0개) 구간: {analysisTargetData.deadRowCount}개 라인
                        </Text>
                      </View>
                      <View style={styles.slipDeadBadge}>
                        <Text style={styles.slipDeadBadgeText}>
                          세로 멸(0개) 구간: {analysisTargetData.deadColCount}개 라인
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>

                {/* 3. 5가지 기본 핵심 지표 */}
                <View style={styles.metricGrid}>
                  <View style={styles.metricItem}>
                    <Text style={styles.metricLabel}>홀짝 비율</Text>
                    <Text style={styles.metricValue}>
                      {analysisTargetData.oddCount} : {analysisTargetData.evenCount}
                    </Text>
                  </View>
                  <View style={styles.metricItem}>
                    <Text style={styles.metricLabel}>번호 총합</Text>
                    <Text style={[styles.metricValue, { color: '#0284c7' }]}>
                      {analysisTargetData.sum}
                    </Text>
                  </View>
                  <View style={styles.metricItem}>
                    <Text style={styles.metricLabel}>고저 비율(22기준)</Text>
                    <Text style={styles.metricValue}>
                      {analysisTargetData.lowCount} : {analysisTargetData.highCount}
                    </Text>
                  </View>
                  <View style={styles.metricItem}>
                    <Text style={styles.metricLabel}>
                      {analysisTargetData.sourceType === 'WINNING'
                        ? (analysisTargetData.sourceIndex > 1
                            ? `직전 제${analysisTargetData.sourceIndex - 1}회 이월수`
                            : '직전 회차 이월수')
                        : `최신 제${latestRound}회 일치수`}
                    </Text>
                    <Text style={[styles.metricValue, { color: '#dc2626' }]}>
                      {analysisTargetData.carryOverNumbers.length > 0
                        ? `${analysisTargetData.carryOverNumbers.join(', ')} (${analysisTargetData.carryOverNumbers.length}개)`
                        : '없음 (0개)'}
                    </Text>
                  </View>
                  <View style={styles.metricItemFull}>
                    <Text style={styles.metricLabel}>AC값 (산술적 복잡도 7~10)</Text>
                    <Text
                      style={[
                        styles.metricValue,
                        {
                          color:
                            calculateACValue(analysisTargetData.numbers) >= 7 &&
                            calculateACValue(analysisTargetData.numbers) <= 10
                              ? '#059669'
                              : '#dc2626',
                        },
                      ]}
                    >
                      AC {calculateACValue(analysisTargetData.numbers)} (
                      {calculateACValue(analysisTargetData.numbers) >= 7 &&
                      calculateACValue(analysisTargetData.numbers) <= 10
                        ? '흔한 범위'
                        : '흔치 않은 형태 (당첨 가능성은 같음)'}
                      )
                    </Text>
                  </View>
                </View>

                {/* 4. 특수수 및 핵심 패턴 심층 지표 */}
                <View style={styles.analysisSectionCard}>
                  <Text style={styles.analysisSectionTitle}>
                    🔍 특수수 및 핵심 패턴 심층 지표
                  </Text>

                  <View style={styles.detailMetricGrid}>
                    <View style={styles.detailMetricCard}>
                      <Text style={styles.detailMetricHeader}>소수 & 합성수 (1포함)</Text>
                      <Text style={styles.detailMetricValue}>
                        소수 <Text style={{ color: '#0284c7', fontWeight: '900' }}>{analysisTargetData.primeNumbers.length}개</Text> : 합성수 <Text style={{ color: '#475569', fontWeight: '900' }}>{analysisTargetData.compositeNumbers.length}개</Text>
                      </Text>
                      <Text style={styles.detailMetricSub}>
                        {analysisTargetData.primeNumbers.length > 0 ? `소수: [${analysisTargetData.primeNumbers.join(', ')}]` : '소수 없음'}
                      </Text>
                    </View>

                    <View style={styles.detailMetricCard}>
                      <Text style={styles.detailMetricHeader}>3의 배수 & 5의 배수</Text>
                      <Text style={styles.detailMetricValue}>
                        3배수 <Text style={{ color: '#16a34a', fontWeight: '900' }}>{analysisTargetData.mult3Numbers.length}개</Text> | 5배수 <Text style={{ color: '#d97706', fontWeight: '900' }}>{analysisTargetData.mult5Numbers.length}개</Text>
                      </Text>
                      <Text style={styles.detailMetricSub}>
                        {analysisTargetData.mult5Numbers.length > 0 ? `5배수: [${analysisTargetData.mult5Numbers.join(', ')}]` : '5배수 없음'}
                      </Text>
                    </View>

                    <View style={styles.detailMetricCard}>
                      <Text style={styles.detailMetricHeader}>쌍둥이수 (11,22,33,44)</Text>
                      <Text style={[styles.detailMetricValue, { color: analysisTargetData.twinNumbers.length > 0 ? '#7c3aed' : '#64748b' }]}>
                        {analysisTargetData.twinNumbers.length > 0 ? `총 ${analysisTargetData.twinNumbers.length}개 [${analysisTargetData.twinNumbers.join(', ')}]` : '없음 (0개)'}
                      </Text>
                      <Text style={styles.detailMetricSub}>
                        {analysisTargetData.twinNumbers.length >= 2 ? '⚠️ 과밀 출현' : '안정 밸런스'}
                      </Text>
                    </View>

                    <View style={styles.detailMetricCard}>
                      <Text style={styles.detailMetricHeader}>끝수 다양성 (고유 4~6종)</Text>
                      <Text style={[styles.detailMetricValue, { color: analysisTargetData.distinctEndsCount >= 4 ? '#059669' : '#dc2626' }]}>
                        총 {analysisTargetData.distinctEndsCount}개 고유 끝수 ({analysisTargetData.distinctEndsCount >= 4 ? '안정 분포' : '과밀 쏠림'})
                      </Text>
                      <Text style={styles.detailMetricSub}>
                        {analysisTargetData.sameEndPairs.length > 0
                          ? analysisTargetData.sameEndPairs.map(([d, list]) => `${d}끝(${list.length})`).join(', ')
                          : '모든 끝수 고유'}
                      </Text>
                    </View>

                    <View style={styles.detailMetricCardFull}>
                      <Text style={styles.detailMetricHeader}>인기 패턴 검사 (1등 당첨금 나눠 가질 위험)</Text>
                      <Text
                        style={[
                          styles.detailMetricValue,
                          { color: analysisTargetData.popularPatternReason ? '#dc2626' : '#059669' },
                        ]}
                      >
                        {analysisTargetData.popularPatternReason
                          ? `⚠️ ${analysisTargetData.popularPatternReason}`
                          : '✅ 흔한 인기 패턴 아님'}
                      </Text>
                      <Text style={styles.detailMetricSub}>
                        당첨 확률은 같지만, 많은 사람이 고르는 조합은 당첨금을 나눠 받을 가능성이 커요.
                      </Text>
                    </View>

                    <View style={styles.detailMetricCardFull}>
                      <Text style={styles.detailMetricHeader}>연속번호(연번) 구성</Text>
                      <Text style={[styles.detailMetricValue, { color: analysisTargetData.consecutivePairsList.length > 0 ? '#2563eb' : '#64748b' }]}>
                        {analysisTargetData.consecutivePairsList.length > 0
                          ? `총 ${analysisTargetData.consecutivePairsList.length}쌍 출현 [${analysisTargetData.consecutivePairsList.join(', ')}]`
                          : '연속 번호 없음 (단독 번호)'}
                      </Text>
                    </View>

                    <View style={styles.detailMetricCardFull}>
                      <Text style={styles.detailMetricHeader}>
                        {analysisTargetData.sourceType === 'WINNING'
                          ? (analysisTargetData.historyEndRound >= 1
                              ? `제${analysisTargetData.sourceIndex}회 제외 · 직전 제${analysisTargetData.historyEndRound}회 기준 핫수 & 콜드수`
                              : '제1회차 기준 핫수 & 콜드수')
                          : `현재 제${latestRound}회 기준 핫수 & 콜드수`}
                      </Text>
                      <View style={styles.hotColdRow}>
                        <View style={styles.hotBadgeBox}>
                          <Text style={styles.hotBadgeTitle}>🔥 핫수 (최단기 출현)</Text>
                          <Text style={styles.hotBadgeNum}>
                            {analysisTargetData.hotNumbersInSet.join(', ')}번
                          </Text>
                          <Text style={styles.hotBadgeSub}>
                            {analysisTargetData.historyEndRound < 1
                              ? '첫 회차 출현'
                              : analysisTargetData.minAbsenceVal === 0
                              ? (analysisTargetData.sourceType === 'WINNING' ? '직전 회차 연속출현' : '최신 공식회차 출현수')
                              : `${analysisTargetData.minAbsenceVal}주 만에 출현`}
                          </Text>
                        </View>

                        <View style={styles.coldBadgeBox}>
                          <Text style={styles.coldBadgeTitle}>❄️ 콜드수 (최장기 미출)</Text>
                          <Text style={styles.coldBadgeNum}>
                            {analysisTargetData.coldNumbersInSet.join(', ')}번
                          </Text>
                          <Text style={styles.coldBadgeSub}>
                            {analysisTargetData.historyEndRound < 1
                              ? '첫 회차 출현'
                              : analysisTargetData.maxAbsenceVal === 0
                              ? (analysisTargetData.sourceType === 'WINNING' ? '직전 회차 연속출현' : '최신 공식회차 출현')
                              : `${analysisTargetData.maxAbsenceVal}주 미출현 후 출현`}
                          </Text>
                        </View>
                      </View>
                    </View>
                  </View>
                </View>

                {/* 5. 역대 회차 누적 등수별 당첨 횟수 */}
                <View style={styles.analysisSectionCard}>
                  <Text style={styles.analysisSectionTitle}>
                    🏆 {analysisTargetData.sourceType === 'WINNING'
                      ? `이전 회차(~제${Math.max(0, analysisTargetData.historyEndRound)}회) 누적 등수별 당첨 횟수`
                      : '역대 회차 누적 등수별 당첨 횟수'}
                  </Text>
                  <View style={styles.rankWinsRow}>
                    <View style={styles.rankWinCol}>
                      <Text style={styles.rankWinLabel}>3등 (5개)</Text>
                      <Text style={styles.rankWinValBlue}>{analysisTargetData.rank3Count}회</Text>
                    </View>
                    <View style={styles.rankWinCol}>
                      <Text style={styles.rankWinLabel}>4등 (4개)</Text>
                      <Text style={styles.rankWinValGreen}>{analysisTargetData.rank4Count}회</Text>
                    </View>
                    <View style={styles.rankWinCol}>
                      <Text style={styles.rankWinLabel}>5등 (3개)</Text>
                      <Text style={styles.rankWinValPurple}>{analysisTargetData.rank5Count}회</Text>
                    </View>
                  </View>
                </View>

                {/* 6. 번호별 최근 30회 빈도 및 직전 미출현 주기 (당첨번호: 현재 회차 제외 이전 회차까지 기준) */}
                <View style={styles.analysisSectionCard}>
                  <Text style={styles.analysisSectionTitle}>
                    📈 번호별 최근 30회 빈도 및 미출현 주기 ({analysisTargetData.sourceType === 'WINNING'
                      ? (analysisTargetData.historyEndRound >= 1
                          ? `제${analysisTargetData.sourceIndex}회 제외 · ~제${analysisTargetData.historyEndRound}회 기준`
                          : '제1회 첫 추첨')
                      : `최신 제${latestRound}회 기준`})
                  </Text>
                  <View style={styles.tableHeader}>
                    <Text style={[styles.thText, { width: '22%' }]}>번호</Text>
                    <Text style={[styles.thText, { width: '38%' }]}>이전 30회 출현</Text>
                    <Text style={[styles.thText, { width: '40%' }]}>추첨 전 미출현 텀</Text>
                  </View>
                  {analysisTargetData.numbers.map((n) => (
                    <View key={`freq-row-${n}`} style={styles.tableRow}>
                      <View style={{ width: '22%', flexDirection: 'row', alignItems: 'center' }}>
                        <View style={[styles.microBall, { backgroundColor: getBallColor(n) }]}>
                          <Text style={styles.microBallText}>{n}</Text>
                        </View>
                      </View>
                      <Text style={[styles.tdText, { width: '38%', fontWeight: 'bold', color: '#1e3a8a' }]}>
                        {analysisTargetData.recent30Counts[n]}회 출현
                      </Text>
                      <Text style={[styles.tdText, { width: '40%', color: '#475569' }]}>
                        {analysisTargetData.absenceWeeks[n] < 0
                          ? '첫 회차 (기준없음)'
                          : analysisTargetData.absenceWeeks[n] === 0
                          ? (analysisTargetData.sourceType === 'WINNING' ? '직전 회차 연속출현' : '최신 회차 출현')
                          : `${analysisTargetData.absenceWeeks[n]}주 미출현 후 출현`}
                      </Text>
                    </View>
                  ))}
                </View>

                {/* [고급 분석 섹션] 번호별 회귀 주기 Z-Score 통계 (당첨번호: 현재 회차 제외 이전 회차까지 기준) */}
                <View style={styles.analysisSectionCard}>
                  <Text style={styles.analysisSectionTitle}>
                    🎯 번호별 회귀 주기 Z-Score 통계 ({analysisTargetData.sourceType === 'WINNING'
                      ? (analysisTargetData.historyEndRound >= 1
                          ? `제${analysisTargetData.sourceIndex}회 제외 · ~제${analysisTargetData.historyEndRound}회 기준`
                          : '제1회 첫 추첨')
                      : '번호별 출현 간격'})
                  </Text>
                  <Text style={styles.pairTableSubGuide}>
                    * {analysisTargetData.sourceType === 'WINNING'
                      ? `제${analysisTargetData.sourceIndex}회 추첨 직전 시점의 평균 출현 간격(μ)·표준편차(σ) 대비 현재 쉬는 기간. 과거 기록일 뿐 다음 출현을 예측하지는 않아요.`
                      : '평균 출현 간격(μ)·표준편차(σ) 대비 현재 쉬는 기간. 과거 기록일 뿐 다음 출현을 예측하지는 않아요.'}
                  </Text>

                  <View style={styles.tableHeader}>
                    <Text style={[styles.thText, { width: '18%' }]}>번호</Text>
                    <Text style={[styles.thText, { width: '30%' }]}>평균주기(편차)</Text>
                    <Text style={[styles.thText, { width: '24%' }]}>Z-값</Text>
                    <Text style={[styles.thText, { width: '28%' }]}>추첨 전 진단</Text>
                  </View>
                  {analysisTargetData.numbers.map((n) => {
                    const zItem = analysisTargetData.zScores?.[n] || {
                      mean: '-',
                      stdDev: '-',
                      zVal: '0.00',
                      status: '기록 부족',
                      color: '#64748b',
                    };

                    return (
                      <View key={`zscore-row-${n}`} style={styles.tableRow}>
                        <View style={{ width: '18%', flexDirection: 'row', alignItems: 'center' }}>
                          <View style={[styles.microBall, { backgroundColor: getBallColor(n) }]}>
                            <Text style={styles.microBallText}>{n}</Text>
                          </View>
                        </View>
                        <Text style={[styles.tdText, { width: '30%', color: '#475569' }]}>
                          {zItem.mean === '-' ? '-' : `${zItem.mean}주 (±${zItem.stdDev})`}
                        </Text>
                        <Text style={[styles.tdText, { width: '24%', fontWeight: 'bold', color: zItem.color }]}>
                          {Number(zItem.zVal) > 0 ? `+${zItem.zVal}` : zItem.zVal}
                        </Text>
                        <Text style={[styles.tdText, { width: '28%', fontWeight: 'bold', color: zItem.color }]}>
                          {zItem.status}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                {/* 7. 번호 내 15개 2수 조합 궁합 순위 및 역대 전체 990쌍 대조 랭킹 */}
                <View style={styles.analysisSectionCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text style={styles.analysisSectionTitle}>
                      🤝 번호 내 15개 2수 조합 궁합 (역대 전체 990쌍 대조)
                    </Text>
                    {analysisTargetData.lowPairCount > 0 && (
                      <View style={styles.badPairWarningBadge}>
                        <Text style={styles.badPairWarningText}>⚠️ 10회미만 {analysisTargetData.lowPairCount}쌍 감지</Text>
                      </View>
                    )}
                  </View>

                  <Text style={styles.pairTableSubGuide}>
                    * 조합 내 순위(1~15위)와 990개 2수 쌍 대비 출현 랭킹 비교 (
                    {analysisTargetData.sourceType === 'WINNING'
                      ? analysisTargetData.historyEndRound >= 1
                        ? `제${analysisTargetData.sourceIndex}회 제외 · ~제${analysisTargetData.historyEndRound}회 기준`
                        : '제1회 첫 추첨 · 이전 기록 없음'
                      : `최신 제${latestRound}회까지 전체 기준`}
                    )
                  </Text>

                  <ScrollView style={{ maxHeight: 250 }} showsVerticalScrollIndicator={true} nestedScrollEnabled={true}>
                    {analysisTargetData.internal15Pairs.map((p, idx) => {
                      const isBad = p.count < 10;
                      return (
                        <View key={`internal-15pair-${idx}`} style={[styles.pairRow, isBad && styles.pairRowBadHighlight]}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={[styles.pairRankBadge, idx < 3 && { color: '#dc2626' }]}>
                              {idx + 1}위
                            </Text>
                            <View style={[styles.microBall, { backgroundColor: getBallColor(p.n1) }]}>
                              <Text style={styles.microBallText}>{p.n1}</Text>
                            </View>
                            <Text style={{ fontWeight: 'bold', color: '#64748b' }}>+</Text>
                            <View style={[styles.microBall, { backgroundColor: getBallColor(p.n2) }]}>
                              <Text style={styles.microBallText}>{p.n2}</Text>
                            </View>
                          </View>

                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={[styles.pairCountText, isBad && { color: '#dc2626', fontWeight: 'bold' }]}>
                              동반 출현: <Text style={{ fontWeight: 'bold' }}>{p.count}회</Text> {isBad ? '(10회미만)' : ''}
                            </Text>
                            <Text style={styles.pairGlobalRankText}>
                              역대 전체: <Text style={{ fontWeight: 'bold', color: '#1e3a8a' }}>{p.globalRank}위</Text> / 990쌍 (상위 {p.percentile}%)
                            </Text>
                          </View>
                        </View>
                      );
                    })}
                  </ScrollView>
                </View>
              </ScrollView>
            )}

            <TouchableOpacity style={styles.confirmBtn} onPress={() => setIsAnalysisModalVisible(false)}>
              <Text style={styles.btnTextWhite}>확인</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* [신규 모달] 제외수 알고리즘 효과 검증 */}
      <Modal
        visible={isBacktestModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsBacktestModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.bottomModalContainer, { maxHeight: '92%' }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.modalTitle}>🧪 제외수 알고리즘 효과 검증</Text>
                <Text style={styles.modalSubtitle}>
                  {backtestData && backtestData.tested > 0
                    ? `제${backtestData.firstRound}회 ~ 제${backtestData.lastRound}회 (${backtestData.tested}회차) 시험 결과`
                    : '과거 회차마다 그 직전까지의 데이터로 제외수를 뽑아 실제 결과와 비교'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setIsBacktestModalVisible(false)} style={styles.closeBtn}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.backtestCountRow}>
              <Text style={styles.backtestCountLabel}>시험 기간:</Text>
              {[50, 100, 300, 1000].map((cnt) => (
                <TouchableOpacity
                  key={`bt-${cnt}`}
                  style={[styles.backtestCountBtn, backtestCount === cnt && styles.backtestCountBtnActive]}
                  onPress={() => runBacktest(cnt)}
                  disabled={isBacktesting}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.backtestCountBtnText, backtestCount === cnt && { color: '#ffffff' }]}>
                    최근 {cnt}회
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.backtestExplainBox}>
              <Text style={styles.backtestExplainText}>
                • <Text style={{ fontWeight: '900' }}>걸린 개수</Text>: 실제 당첨번호 6개 중 제외수에 들어가 버린 평균 개수 (적을수록 좋음){'\n'}
                • <Text style={{ fontWeight: '900' }}>무작위 기대</Text>: 같은 개수를 아무렇게나 골랐을 때의 평균{'\n'}
                • <Text style={{ fontWeight: '900' }}>6개 모두 피함</Text>: 제외수가 당첨번호를 하나도 건드리지 않은 회차 비율 (높을수록 좋음)
              </Text>
            </View>

            {isBacktesting ? (
              <View style={{ paddingVertical: 40, alignItems: 'center' }}>
                <ActivityIndicator size="large" color="#2563eb" />
                <Text style={[styles.modalSubtitle, { marginTop: 10 }]}>과거 회차를 하나씩 계산하는 중...</Text>
              </View>
            ) : backtestData && backtestData.tested > 0 ? (
              <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
                {EXCLUSION_ALGOS.map(({ key, label }) => {
                  const R = backtestData.results[key];
                  const avgExcluded = R.rounds ? R.totalExcluded / R.rounds : 0;
                  const avgActual = R.rounds ? R.actualHits / R.rounds : 0;
                  const avgExpected = R.rounds ? R.expectedHits / R.rounds : 0;
                  const cleanActualPct = R.rounds ? (R.cleanActual / R.rounds) * 100 : 0;
                  const cleanExpectedPct = R.rounds ? (R.cleanExpected / R.rounds) * 100 : 0;
                  const ratio = avgExpected > 0 ? avgActual / avgExpected : null;

                  let verdict = '해당 번호가 거의 없음';
                  let verdictColor = '#64748b';
                  if (ratio !== null && avgExcluded >= 0.5) {
                    if (ratio < 0.85) {
                      verdict = '✅ 무작위보다 덜 걸림';
                      verdictColor = '#059669';
                    } else if (ratio > 1.15) {
                      verdict = '❌ 무작위보다 더 걸림';
                      verdictColor = '#dc2626';
                    } else {
                      verdict = '➖ 무작위와 비슷';
                      verdictColor = '#475569';
                    }
                  }

                  return (
                    <View key={`bt-row-${key}`} style={styles.backtestRow}>
                      <View style={styles.backtestRowTop}>
                        <Text style={styles.backtestRowTitle}>{label}</Text>
                        <Text style={[styles.backtestVerdict, { color: verdictColor }]}>{verdict}</Text>
                      </View>
                      <Text style={styles.backtestRowDetail}>
                        평균 제외 {avgExcluded.toFixed(1)}개 · 걸린 개수 {avgActual.toFixed(2)}개 (무작위 기대 {avgExpected.toFixed(2)}개)
                      </Text>
                      <Text style={styles.backtestRowDetail}>
                        6개 모두 피함 {cleanActualPct.toFixed(1)}% (무작위 기대 {cleanExpectedPct.toFixed(1)}%)
                      </Text>
                    </View>
                  );
                })}

                <Text style={styles.backtestFootnote}>
                  ※ 시험 기간이 짧으면 우연만으로도 ±15% 정도 차이가 날 수 있어요. 기간을 바꿔도 같은 결과가 꾸준히 나와야 의미가 있어요.
                  {'\n'}※ 로또 추첨은 매번 독립적이라, 기간을 길게 할수록 대부분 '무작위와 비슷'으로 모이는 것이 정상이에요.
                </Text>
              </ScrollView>
            ) : (
              <Text style={[styles.modalSubtitle, { paddingVertical: 30, textAlign: 'center' }]}>
                {backtestData ? '검증할 과거 데이터가 부족합니다.' : '위에서 시험 기간을 눌러 검증을 시작하세요.'}
              </Text>
            )}

            <View style={styles.modalFooterRow}>
              <TouchableOpacity
                style={[styles.confirmBtn, { flex: 1, backgroundColor: '#b91c1c' }]}
                onPress={() => {
                  setIsBacktestModalVisible(false);
                  setTimeout(() => setIsExcludeModalVisible(true), 350);
                }}
              >
                <Text style={styles.btnTextWhite}>제외수 설정으로</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.confirmBtn, { flex: 1 }]} onPress={() => setIsBacktestModalVisible(false)}>
                <Text style={styles.btnTextWhite}>닫기</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [신규 모달] 백업 복원 */}
      <Modal
        visible={isRestoreModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsRestoreModalVisible(false)}
      >
        <View style={styles.centerModalOverlay}>
          <View style={styles.excludePopupBox}>
            <View style={[styles.excludeHeaderBox, { backgroundColor: '#0f766e' }]}>
              <Text style={[styles.excludeHeaderTitle, { color: '#ffffff' }]}>📥 백업 복원</Text>
              <TouchableOpacity
                onPress={() => setIsRestoreModalVisible(false)}
                style={styles.excludeCloseTouch}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={[styles.excludeCloseX, { color: '#ffffff' }]}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={{ padding: 14 }}>
              <Text style={styles.restoreGuideText}>
                1. 카톡·메모 등에 보관해 둔 백업 글을 길게 눌러 전체 복사해요.{'\n'}
                2. 아래 칸을 길게 눌러 붙여넣기 해요.{'\n'}
                3. [복원하기]를 누르고 합치기 / 덮어쓰기를 골라요.
              </Text>
              <TextInput
                style={styles.restoreInput}
                value={restoreText}
                onChangeText={setRestoreText}
                multiline
                placeholder="여기에 백업 글을 붙여넣으세요"
                textAlignVertical="top"
                autoCorrect={false}
                autoCapitalize="none"
              />
              <Text style={styles.restoreCountText}>붙여넣은 글자 수: {restoreText.length.toLocaleString()}자</Text>
            </View>

            <View style={styles.excludePopupBtnRow}>
              <TouchableOpacity
                style={[styles.excludeConfirmOrangeBtn, { backgroundColor: '#0f766e' }]}
                onPress={handleRestoreData}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>복원하기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.excludeResetBlueBtn, { backgroundColor: '#64748b' }]}
                onPress={() => setIsRestoreModalVisible(false)}
                activeOpacity={0.8}
              >
                <Text style={styles.btnTextWhiteBold}>닫기</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* [모달 8] QR 코드 스캐너 모달 (세로 고정) */}
      <Modal
        visible={isCameraModalVisible}
        animationType="fade"
        supportedOrientations={['portrait']}
        onRequestClose={() => setIsCameraModalVisible(false)}
      >
        <View style={styles.scannerWrapper}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={scanned ? undefined : handleBarcodeScanned}
          />

          <SafeAreaView style={styles.scannerOverlay}>
            <View style={styles.scannerHeader}>
              <Text style={styles.scannerHeaderTitle}>QR 스캔</Text>
              <TouchableOpacity
                onPress={() => setIsCameraModalVisible(false)}
                style={styles.scannerCloseBtn}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              >
                <Text style={styles.scannerCloseIcon}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.scannerBody}>
              <View style={styles.scanTargetBox}>
                <View style={[styles.cornerBracket, styles.bracketTL]} />
                <View style={[styles.cornerBracket, styles.bracketTR]} />
                <View style={[styles.cornerBracket, styles.bracketBL]} />
                <View style={[styles.cornerBracket, styles.bracketBR]} />
              </View>
            </View>

            <View style={styles.scannerFooter}>
              <Text style={styles.scannerGuideText}>QR 코드를 프레임 안에 비춰주세요</Text>
              <Text style={styles.scannerSubGuideText}>자동으로 번호를 판독해 당첨 결과를 실시간 대조합니다</Text>

              <TouchableOpacity
                style={styles.scannerBottomBtn}
                onPress={() => setIsCameraModalVisible(false)}
                activeOpacity={0.75}
              >
                <Text style={styles.scannerBottomBtnText}>닫기</Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </View>
      </Modal>

      {/* [모달 9] QR 코드 당첨 대조 결과 모달 */}
      <Modal
        visible={isQrResultModalVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setIsQrResultModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.bottomModalContainer, { maxHeight: '92%' }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>🎫 QR 당첨 확인 결과</Text>
                <Text style={styles.modalSubtitle}>
                  제 {qrResultData?.round}회 복권 대조 (추첨일: {qrResultData?.winningInfo?.drwNoDate || '확인 중'})
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setIsQrResultModalVisible(false)}
                style={styles.closeBtn}
              >
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            {qrResultData?.winningInfo && (
              <View style={styles.winningReferenceBar}>
                <Text style={styles.winningReferenceTitle}>
                  제{qrResultData.round}회 공식 당첨번호 {qrResultData.winningInfo.isPending && '(미추첨/확인대기)'}
                </Text>
                <View style={styles.winningRefBallsRow}>
                  {(qrResultData.winningInfo.isPending ? PENDING_BALL_SLOTS : qrResultData.winningInfo.numbers).map((n, idx) => (
                    <View key={`qr-win-${idx}`} style={[styles.refBall, { backgroundColor: qrResultData.winningInfo.isPending ? '#cbd5e1' : getBallColor(n) }]}>
                      <Text style={styles.refBallText}>{qrResultData.winningInfo.isPending ? '?' : n}</Text>
                    </View>
                  ))}
                  <Text style={styles.refPlus}>+</Text>
                  <View style={[styles.refBall, { backgroundColor: qrResultData.winningInfo.isPending ? '#cbd5e1' : getBallColor(qrResultData.winningInfo.bnusNo) }]}>
                    <Text style={styles.refBallText}>{qrResultData.winningInfo.isPending ? '?' : qrResultData.winningInfo.bnusNo}</Text>
                  </View>
                </View>
              </View>
            )}

            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false}>
              {qrResultData?.games.map((game, idx) => {
                const res = qrResultData.results?.[idx] || {
                  rank: '조회 대기',
                  grade: 0,
                  color: '#64748b',
                  bg: '#f1f5f9',
                };
                const winNums = (!qrResultData.winningInfo?.isPending && qrResultData.winningInfo?.numbers) ? qrResultData.winningInfo.numbers : [];
                const bonusNum = !qrResultData.winningInfo?.isPending ? qrResultData.winningInfo?.bnusNo : null;

                return (
                  <View key={`qr-res-${idx}`} style={styles.savedGameItem}>
                    <View style={styles.savedRowTop}>
                      <View style={styles.gameTopLeftGroup}>
                        <View style={styles.miniBadge}>
                          <Text style={styles.miniBadgeText}>{gameLabels[idx] || `${idx + 1}`}</Text>
                        </View>
                        <View style={[styles.resultBadge, { backgroundColor: res.bg }]}>
                          <Text style={[styles.resultBadgeText, { color: res.color }]}>
                            {res.rank}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.savedBallsRow}>
                      {game.map((num) => {
                        const isMatched = winNums.includes(num);
                        const isBonus = num === bonusNum;

                        return (
                          <View
                            key={`qr-b-${idx}-${num}`}
                            style={[
                              styles.miniBall,
                              { backgroundColor: getBallColor(num) },
                              isMatched && styles.matchedBallHighlight,
                              isBonus && styles.bonusBallHighlight,
                            ]}
                          >
                            <Text style={styles.miniBallText}>{num}</Text>
                            {isMatched && <Text style={styles.matchMark}>✓</Text>}
                            {isBonus && <Text style={styles.bonusMark}>B</Text>}
                          </View>
                        );
                      })}
                    </View>
                  </View>
                );
              })}
            </ScrollView>

            <View style={styles.modalFooterRow}>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={async () => {
                  if (!qrResultData) return;
                  const now = new Date();
                  const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(
                    now.getDate()
                  ).padStart(2, '0')} (QR ${qrResultData.round}회)`;

                  const newEntry = {
                    id: Date.now().toString(),
                    date: dateStr,
                    games: qrResultData.games,
                    targetRound: qrResultData.round, // QR 복권의 실제 회차
                  };

                  const updated = [newEntry, ...savedSets];
                  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
                  setSavedSets(updated);
                  Alert.alert('보관 완료', '스캔한 번호가 보관함에 저장되었습니다.');
                  setIsQrResultModalVisible(false);
                }}
              >
                <Text style={styles.btnTextWhite}>💾 보관함에 담기</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.confirmBtn, { flex: 1 }]}
                onPress={() => {
                  setIsQrResultModalVisible(false);
                  setScanned(false);
                  setIsCameraModalVisible(true);
                }}
              >
                <Text style={styles.btnTextWhite}>다시 스캔</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// -----------------------------------------------------------------
// 스타일시트
// -----------------------------------------------------------------
const styles = StyleSheet.create({
  fullScreenContainer: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  backgroundImage: {
    width: SCREEN_WIDTH,
    height: '100%',
    alignItems: 'center',
    position: 'relative',
  },
  goldCoinTrigger: {
    position: 'absolute',
    top: '48.5%',
    width: SCREEN_WIDTH * 0.44,
    height: SCREEN_WIDTH * 0.44,
    borderRadius: (SCREEN_WIDTH * 0.44) / 2,
  },
  menuGridContainer: {
    position: 'absolute',
    bottom: '7.5%',
    width: '90%',
    height: '19%',
    justifyContent: 'space-between',
  },
  menuGridRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    height: '46%',
  },
  menuGridItem: {
    width: '48%',
    height: '100%',
    borderRadius: 20,
    position: 'relative',
  },
  mainBadgeCounter: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#dc2626',
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
    borderWidth: 2,
    borderColor: '#ffffff',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.3,
    shadowRadius: 2,
  },
  mainBadgeCounterText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '900',
  },
  savedModalCounterBadge: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  savedModalCounterBadgeText: {
    color: '#2563eb',
    fontSize: 12,
    fontWeight: '800',
  },
  manualWinningTopBtn: {
    backgroundColor: '#1e3a8a',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    elevation: 1,
  },
  manualWinningTopBtnText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '900',
  },
  naverTopIntegratedBtn: {
    backgroundColor: '#03c75a',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    elevation: 1,
  },
  naverTopIntegratedBtnText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '900',
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'flex-end',
  },
  bottomModalContainer: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: Platform.OS === 'android' ? 36 : 28,
    maxHeight: '94%',
  },

  fullScreenModalContainer: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  fullScreenModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 4,
  },
  fullScreenScroll: {
    flex: 1,
    paddingHorizontal: 16,
  },

  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  headerRefreshBtn: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  headerRefreshText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#2563eb',
  },
  closeBtn: { padding: 6 },
  closeBtnText: { fontSize: 18, color: '#94a3b8', fontWeight: 'bold' },

  analysisNavSubBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginVertical: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  analysisNavBtn: {
    backgroundColor: '#2563eb',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 7,
  },
  analysisNavBtnDisabled: {
    backgroundColor: '#cbd5e1',
  },
  analysisNavBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '800',
  },
  analysisNavBtnTextDisabled: {
    color: '#94a3b8',
  },
  analysisNavCenterInfo: {
    alignItems: 'center',
  },
  analysisNavRoundBadge: {
    fontSize: 14,
    fontWeight: '900',
    color: '#0f172a',
  },

  optimizeAffinBtn: {
    backgroundColor: '#f59e0b',
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
  },
  optimizeAffinBtnText: {
    fontSize: 10.5,
    fontWeight: '900',
    color: '#ffffff',
  },
  analysisDeleteBtn: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  analysisDeleteBtnText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#dc2626',
  },

  // [당첨번호 전용] 직전 회차 비교 카드 스타일
  prevRoundCompareCard: {
    backgroundColor: '#eff6ff',
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
    borderRadius: 12,
    padding: 10,
    marginBottom: 10,
  },
  prevRoundCompareHeader: {
    marginBottom: 6,
  },
  prevRoundCompareTitle: {
    fontSize: 12.5,
    fontWeight: '900',
    color: '#1e3a8a',
  },
  prevRoundCompareSubDate: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#3b82f6',
    marginTop: 2,
  },
  prevRoundBallsBox: {
    backgroundColor: '#ffffff',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: '#dbeafe',
    marginBottom: 8,
  },
  prevRoundBallsLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#475569',
    marginBottom: 4,
  },
  prevRoundBallsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  prevMiniBall: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  prevCarryHighlight: {
    borderWidth: 2.5,
    borderColor: '#dc2626',
    transform: [{ scale: 1.08 }],
  },
  prevMiniBallText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '900',
  },
  prevPlusText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#94a3b8',
    marginHorizontal: 2,
  },
  prevCompareGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  prevCompareItem: {
    width: '48.8%',
    backgroundColor: '#ffffff',
    borderRadius: 8,
    padding: 7,
    borderWidth: 1,
    borderColor: '#dbeafe',
  },
  prevCompareItemLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
    marginBottom: 2,
  },
  prevCompareItemVal: {
    fontSize: 12,
    fontWeight: '900',
    color: '#0f172a',
  },
  prevCompareItemSub: {
    fontSize: 10,
    fontWeight: '700',
    color: '#475569',
    marginTop: 2,
  },
  prevBonusPromoTag: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#d97706',
    marginTop: 2,
  },
  savedCompareFallbackNote: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#b45309',
    marginTop: 3,
  },
  prevRoundEmptyNotice: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
    paddingVertical: 4,
  },

  manualTopOptionBtn: {
    backgroundColor: '#0f172a',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    marginVertical: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  manualTopOptionBtnText: {
    color: '#38bdf8',
    fontSize: 13,
    fontWeight: '800',
  },

  threeOptionBtnRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 8,
    marginTop: 2,
  },
  bottomOptionBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  strictOptionBtn: {
    backgroundColor: '#059669',
  },
  wheelingOptionBtn: {
    backgroundColor: '#7c3aed',
  },
  normalOptionBtn: {
    backgroundColor: '#2563eb',
  },
  bottomOptionBtnTitle: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '900',
  },
  bottomOptionBtnSub: {
    color: '#e2e8f0',
    fontSize: 9.5,
    fontWeight: '600',
    marginTop: 2,
  },
  modalScroll: { maxHeight: 330, marginBottom: 8 },
  modalFooterRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  confirmBtn: {
    backgroundColor: '#334155',
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  saveBtn: {
    flex: 1.2,
    backgroundColor: '#d97706',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  btnTextWhite: { color: '#ffffff', fontWeight: '800', fontSize: 14 },
  btnTextWhiteBold: { color: '#ffffff', fontWeight: '900', fontSize: 14 },

  exportButtonGroup: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  exportPdfBtn: {
    flex: 1,
    backgroundColor: '#dc2626',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  exportPdfBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
  exportExcelBtn: {
    flex: 1,
    backgroundColor: '#16a34a',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  exportExcelBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
  deleteAllSavedBtn: {
    flex: 1.2,
    backgroundColor: '#475569',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  deleteAllSavedBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },

  centerModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  excludePopupBox: {
    width: POPUP_WIDTH,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    overflow: 'hidden',
    elevation: 10,
  },
  excludeHeaderBox: {
    backgroundColor: '#d1d5db',
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  excludeHeaderTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: '#1e293b',
  },
  excludeCloseTouch: {
    position: 'absolute',
    right: 14,
    padding: 4,
  },
  excludeCloseX: {
    fontSize: 20,
    color: '#6b7280',
    fontWeight: 'bold',
  },
  excludeCountBar: {
    backgroundColor: '#bfdbfe',
    paddingVertical: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  excludeCountText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1e3a8a',
  },
  excludeCountHighlight: {
    color: '#2563eb',
    fontSize: 13,
  },

  smartFormulaPanel: {
    backgroundColor: '#f8fafc',
    marginHorizontal: 10,
    marginTop: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  smartAuto12Btn: {
    backgroundColor: '#b91c1c',
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    alignItems: 'center',
    marginBottom: 10,
    elevation: 2,
  },
  smartAuto12BtnTitle: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '900',
  },
  smartAuto12BtnSub: {
    color: '#fecaca',
    fontSize: 9.5,
    fontWeight: '600',
    marginTop: 2,
    textAlign: 'center',
  },
  algoSectionHeaderTitle: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#334155',
    marginBottom: 8,
  },
  algoButtonsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  algoGridBtn: {
    width: '48.8%',
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingVertical: 7,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  algoGridBtnTitle: {
    fontSize: 11,
    fontWeight: '900',
    color: '#1e293b',
  },
  algoGridBtnSub: {
    fontSize: 9,
    color: '#64748b',
    marginTop: 2,
    fontWeight: '700',
  },

  excludeBallWrapper: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: BALL_GAP,
  },
  standardLottoBall: {
    width: BALL_SIZE,
    height: BALL_SIZE,
    borderRadius: BALL_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 3,
    position: 'relative',
  },
  standardLottoBallText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '900',
  },
  standardLottoBallExcluded: {
    backgroundColor: '#cbd5e1',
    opacity: 0.35,
    elevation: 0,
  },
  standardLottoBallTextExcluded: {
    color: '#64748b',
    textDecorationLine: 'line-through',
  },
  ballStrikeBadge: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ballStrikeX: {
    color: '#dc2626',
    fontSize: 22,
    fontWeight: '900',
  },

  excludePopupBtnRow: {
    flexDirection: 'row',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: '#ffffff',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#e2e8f0',
  },
  excludeConfirmOrangeBtn: {
    flex: 1,
    backgroundColor: '#f97316',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  excludeInvertPurpleBtn: {
    flex: 1.1,
    backgroundColor: '#7c3aed',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  excludeResetBlueBtn: {
    flex: 1,
    backgroundColor: '#0284c7',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },

  manualSelectionBar: {
    backgroundColor: '#f1f5f9',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  manualSelectionBarTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  manualMiniBallsPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 28,
  },
  manualPlaceholderText: {
    fontSize: 12,
    color: '#94a3b8',
    fontWeight: '600',
  },
  manualSelectedMiniBall: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualSelectedMiniBallText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },
  manualLottoBallSelected: {
    borderWidth: 3,
    borderColor: '#059669',
    transform: [{ scale: 1.08 }],
  },
  manualSelectedBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#059669',
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualSelectedBadgeCheck: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '900',
  },

  manualWinningInputForm: {
    backgroundColor: '#f8fafc',
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  manualWinningInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  manualWinningInputLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#334155',
    marginRight: 6,
  },
  manualWinningTextInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
    flex: 1,
  },
  manualWinningSelectionDisplay: {
    marginTop: 4,
  },
  manualWinningSelectionTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  manualWinningBallsPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  manualEmptyBallSlot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
  },
  manualEmptyBallText: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '800',
  },
  manualWinningPlusText: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#64748b',
    marginHorizontal: 2,
  },
  manualWinningGuideSub: {
    fontSize: 9.5,
    color: '#64748b',
    marginTop: 6,
  },

  oppositeActionBtn: {
    backgroundColor: '#8b5cf6',
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 6,
  },
  oppositeActionBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
  oppositeBannerBtn: {
    backgroundColor: '#f5f3ff',
    borderWidth: 1.5,
    borderColor: '#ddd6fe',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  oppositeBannerBtnTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#6d28d9',
  },
  oppositeBannerBtnSub: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8b5cf6',
  },
  winningReferenceBar: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  winningRefHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  winningReferenceTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  smallRefreshTouch: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  smallRefreshTouchText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#2563eb',
  },
  winningRefBallsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 24,
  },
  refBall: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refBallText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },
  refPlus: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#94a3b8',
    marginHorizontal: 2,
  },
  emptyBox: { alignItems: 'center', paddingVertical: 40 },
  emptyText: { fontSize: 15, color: '#64748b', fontWeight: '600' },
  emptySubText: { fontSize: 12, color: '#94a3b8', marginTop: 4 },
  savedCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    elevation: 2,
  },
  savedCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingBottom: 8,
    marginBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e2e8f0',
  },
  savedDate: { fontSize: 12, color: '#64748b', fontWeight: '600' },
  delText: { fontSize: 11, color: '#94a3b8', fontWeight: 'bold' },
  savedGameItem: {
    marginVertical: 6,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#f1f5f9',
  },
  savedRowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  gameTopLeftGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  miniBadge: {
    paddingHorizontal: 6,
    height: 20,
    borderRadius: 6,
    backgroundColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniBadgeText: { color: '#ffffff', fontSize: 10, fontWeight: 'bold' },
  resultBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  resultBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  singleGameDeleteTouch: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  singleGameDeleteText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#dc2626',
  },
  savedBallsRow: {
    flexDirection: 'row',
    gap: 4,
    marginVertical: 4,
  },
  miniBall: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  miniBallText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },
  matchedBallHighlight: {
    borderWidth: 2,
    borderColor: '#dc2626',
  },
  bonusBallHighlight: {
    borderWidth: 2,
    borderColor: '#2563eb',
  },
  matchMark: {
    position: 'absolute',
    top: -2,
    right: -2,
    fontSize: 8,
    color: '#dc2626',
    fontWeight: '900',
  },
  bonusMark: {
    position: 'absolute',
    top: -2,
    right: -2,
    fontSize: 8,
    color: '#2563eb',
    fontWeight: '900',
  },
  historyStatsBox: {
    marginTop: 4,
  },
  historyStatsTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
  },
  historyTotalText: {
    color: '#dc2626',
    fontWeight: '800',
  },
  historyDetailText: {
    fontSize: 10,
    color: '#64748b',
    marginTop: 1,
  },
  gameCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    padding: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  badge: {
    backgroundColor: '#1e293b',
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: 'bold',
  },
  ballsRow: {
    flexDirection: 'row',
    gap: 6,
    flex: 1,
    justifyContent: 'center',
  },
  ball: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
    position: 'relative',
  },
  ballText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '900',
  },
  roundItemCard: {
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e2e8f0',
  },
  roundItemTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  roundItemInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  roundNumberBadge: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
  },
  roundItemDateText: {
    fontSize: 11,
    color: '#64748b',
  },
  roundItemActionsRow: {
    flexDirection: 'row',
  },
  miniBallsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  listMiniBall: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listMiniBallText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
  miniPlusSign: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#94a3b8',
    marginHorizontal: 1,
  },
  analysisSmallBtn: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  analysisSmallBtnText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#2563eb',
  },
  analysisBallsCard: {
    backgroundColor: '#f8fafc',
    padding: 12,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 10,
  },
  analysisBallsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  analysisBall: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  analysisBallText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  analysisPlus: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#94a3b8',
  },

  detailMetricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  detailMetricCard: {
    width: '48.5%',
    backgroundColor: '#ffffff',
    borderRadius: 8,
    padding: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailMetricCardFull: {
    width: '100%',
    backgroundColor: '#ffffff',
    borderRadius: 8,
    padding: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailMetricHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    marginBottom: 3,
  },
  detailMetricValue: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#1e293b',
  },
  detailMetricSub: {
    fontSize: 10,
    color: '#94a3b8',
    marginTop: 2,
    fontWeight: '600',
  },
  hotColdRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  hotBadgeBox: {
    flex: 1,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 6,
    padding: 6,
    alignItems: 'center',
  },
  hotBadgeTitle: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b91c1c',
  },
  hotBadgeNum: {
    fontSize: 14,
    fontWeight: '900',
    color: '#dc2626',
    marginVertical: 1,
  },
  hotBadgeSub: {
    fontSize: 9.5,
    color: '#7f1d1d',
    fontWeight: '600',
  },
  coldBadgeBox: {
    flex: 1,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 6,
    padding: 6,
    alignItems: 'center',
  },
  coldBadgeTitle: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1d4ed8',
  },
  coldBadgeNum: {
    fontSize: 14,
    fontWeight: '900',
    color: '#2563eb',
    marginVertical: 1,
  },
  coldBadgeSub: {
    fontSize: 9.5,
    color: '#1e3a8a',
    fontWeight: '600',
  },

  slipCardHeader: {
    marginBottom: 6,
  },
  slipSubDesc: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },

  patternToggleControlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f1f5f9',
    padding: 6,
    borderRadius: 8,
    marginBottom: 8,
  },
  patternToggleControlLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
    marginLeft: 2,
  },
  patternToggleBtn: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingVertical: 4,
    alignItems: 'center',
  },
  patternToggleBtn1Active: {
    backgroundColor: '#fee2e2',
    borderColor: '#ef4444',
  },
  patternToggleBtn2Active: {
    backgroundColor: '#e0f2fe',
    borderColor: '#0284c7',
  },
  patternToggleBtn3Active: {
    backgroundColor: '#dcfce7',
    borderColor: '#16a34a',
  },
  patternToggleBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  patternToggleBtnTextActive: {
    fontWeight: '900',
    color: '#0f172a',
  },

  slipGridBox: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 6,
    alignItems: 'center',
  },
  slipGridRow: {
    flexDirection: 'row',
    gap: 4,
    marginVertical: 2,
  },
  slipCell: {
    width: (POPUP_WIDTH - 80) / 7,
    height: 26,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#ffffff',
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  slipCellEmpty: {
    width: (POPUP_WIDTH - 80) / 7,
    height: 26,
    backgroundColor: 'transparent',
  },
  slipCellMarked: {
    backgroundColor: '#1e293b',
    borderColor: '#0f172a',
  },
  slipCellText: {
    fontSize: 10,
    color: '#64748b',
    fontWeight: '700',
  },
  slipCellTextMarked: {
    color: '#ffffff',
    fontWeight: '900',
  },
  slipCheckBar: {
    position: 'absolute',
    width: '80%',
    height: 3,
    backgroundColor: '#ef4444',
    bottom: 2,
    borderRadius: 1,
  },

  overlayDotContainer: {
    position: 'absolute',
    top: 2,
    right: 2,
    flexDirection: 'row',
    gap: 2,
  },
  overlayDotRed: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#dc2626',
  },
  overlayDotBlue: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#0284c7',
  },
  overlayDotGreen: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#16a34a',
  },

  slipStatsPanel: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  slipStatRow: {
    marginVertical: 2,
  },
  slipStatLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  slipStatValue: {
    fontSize: 10,
    color: '#1e3a8a',
    fontWeight: 'bold',
    marginTop: 1,
  },
  slipBadgeRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 6,
  },
  slipDeadBadge: {
    flex: 1,
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingVertical: 4,
    borderRadius: 6,
    alignItems: 'center',
  },
  slipDeadBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b91c1c',
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  metricItem: {
    width: '48.5%',
    backgroundColor: '#f1f5f9',
    padding: 8,
    borderRadius: 8,
  },
  metricItemFull: {
    width: '100%',
    backgroundColor: '#f1f5f9',
    padding: 8,
    borderRadius: 8,
  },
  metricLabel: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '700',
  },
  metricValue: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 2,
  },
  analysisSectionCard: {
    backgroundColor: '#f8fafc',
    padding: 10,
    borderRadius: 10,
    marginBottom: 10,
  },
  analysisSectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1e293b',
    marginBottom: 6,
  },
  pairTableSubGuide: {
    fontSize: 10,
    color: '#64748b',
    marginBottom: 6,
  },
  badPairWarningBadge: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badPairWarningText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#dc2626',
  },
  rankWinsRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  rankWinCol: {
    alignItems: 'center',
  },
  rankWinLabel: {
    fontSize: 11,
    color: '#64748b',
  },
  rankWinValBlue: { fontSize: 13, fontWeight: '800', color: '#2563eb' },
  rankWinValGreen: { fontSize: 13, fontWeight: '800', color: '#059669' },
  rankWinValPurple: { fontSize: 13, fontWeight: '800', color: '#7c3aed' },
  tableHeader: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 4,
    marginBottom: 4,
  },
  thText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 5,
  },
  microBall: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  microBallText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
  tdText: {
    fontSize: 11,
  },
  pairRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderRadius: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#f1f5f9',
  },
  pairRowBadHighlight: {
    backgroundColor: '#fff1f2',
    borderWidth: 1,
    borderColor: '#fecdd3',
    marginVertical: 1.5,
  },
  pairRankBadge: {
    fontSize: 11,
    fontWeight: '800',
    color: '#d97706',
    width: 32,
  },
  pairCountText: {
    fontSize: 11,
    color: '#334155',
  },
  pairGlobalRankText: {
    fontSize: 9.5,
    color: '#64748b',
    marginTop: 1,
  },
  scannerWrapper: {
    flex: 1,
    backgroundColor: '#000000',
  },
  scannerOverlay: {
    flex: 1,
    justifyContent: 'space-between',
  },
  scannerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  scannerHeaderTitle: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: '800',
  },
  scannerCloseBtn: {
    padding: 6,
  },
  scannerCloseIcon: {
    color: '#ffffff',
    fontSize: 22,
    fontWeight: 'bold',
  },
  scannerBody: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanTargetBox: {
    width: 240,
    height: 240,
    position: 'relative',
  },
  cornerBracket: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderColor: '#38bdf8',
  },
  bracketTL: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4 },
  bracketTR: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4 },
  bracketBL: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4 },
  bracketBR: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4 },
  scannerFooter: {
    alignItems: 'center',
    paddingBottom: 30,
    paddingHorizontal: 20,
  },
  scannerGuideText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 4,
  },
  scannerSubGuideText: {
    color: '#94a3b8',
    fontSize: 12,
    textAlign: 'center',
    marginBottom: 16,
  },
  scannerBottomBtn: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingVertical: 10,
    paddingHorizontal: 32,
    borderRadius: 8,
  },
  scannerBottomBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
  searchRow: {
    flexDirection: 'row',
    gap: 6,
    marginVertical: 6,
  },
  searchInput: {
    flex: 1,
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
  },
  searchBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  roundBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  roundBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#2563eb',
  },
  disabledText: {
    color: '#cbd5e1',
  },
  currentRoundText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
  },
  // [신규] 보관함 보기 방식
  savedViewToggleRow: {
    flexDirection: 'row',
    gap: 6,
    marginHorizontal: 16,
    marginBottom: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    padding: 4,
  },
  savedViewToggleBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  savedViewToggleBtnActive: {
    backgroundColor: '#ffffff',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 2,
  },
  savedViewToggleText: { fontSize: 12.5, fontWeight: '700', color: '#64748b' },
  savedViewToggleTextActive: { color: '#0f172a', fontWeight: '900' },
  allModeMetaText: { fontSize: 10.5, color: '#64748b', marginBottom: 4 },
  // [신규] 추천 필터 버튼
  recommendedOptionBtn: {
    backgroundColor: '#047857',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
    marginBottom: 6,
    elevation: 2,
  },
  recommendedOptionBtnTitle: { color: '#ffffff', fontSize: 13.5, fontWeight: '900' },
  recommendedOptionBtnSub: { color: '#d1fae5', fontSize: 9.5, fontWeight: '600', marginTop: 2, textAlign: 'center' },
  // [신규] 효과 검증
  honestNoteBox: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 8,
    padding: 8,
    marginBottom: 10,
  },
  honestNoteText: {
    fontSize: 10.5,
    color: '#92400e',
    fontWeight: '700',
    lineHeight: 16,
  },
  backtestOpenBtn: {
    marginTop: 6,
    backgroundColor: '#1d4ed8',
    borderRadius: 7,
    paddingVertical: 8,
    alignItems: 'center',
  },
  backtestOpenBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '900' },
  backtestCountRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginVertical: 8 },
  backtestCountLabel: { fontSize: 11, fontWeight: '800', color: '#475569' },
  backtestCountBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    backgroundColor: '#eff6ff',
    alignItems: 'center',
  },
  backtestCountBtnActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  backtestCountBtnText: { fontSize: 10.5, fontWeight: '800', color: '#2563eb' },
  backtestExplainBox: { backgroundColor: '#f8fafc', borderRadius: 8, padding: 8, marginBottom: 8 },
  backtestExplainText: { fontSize: 10.5, color: '#475569', lineHeight: 16 },
  backtestRow: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  backtestRowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 },
  backtestRowTitle: { fontSize: 13, fontWeight: '900', color: '#0f172a' },
  backtestVerdict: { fontSize: 11.5, fontWeight: '900' },
  backtestRowDetail: { fontSize: 11, color: '#475569', marginTop: 1 },
  backtestFootnote: { fontSize: 10, color: '#64748b', marginTop: 10, marginBottom: 6, lineHeight: 15 },
  // [신규] 구매 회차 배지
  targetRoundBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  targetRoundBadgeUnset: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  targetRoundBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#047857',
  },
  // [신규] 백업·복원 스타일
  backupBtn: {
    flex: 1,
    backgroundColor: '#0f766e',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  backupBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  restoreBtn: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#0f766e',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  restoreBtnText: { color: '#0f766e', fontSize: 13, fontWeight: '800' },
  restoreGuideText: {
    fontSize: 12,
    lineHeight: 19,
    color: '#334155',
    fontWeight: '600',
    marginBottom: 10,
  },
  restoreInput: {
    height: 160,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    padding: 10,
    fontSize: 11,
  },
  restoreCountText: {
    fontSize: 10.5,
    color: '#64748b',
    marginTop: 6,
    textAlign: 'right',
  },
  // [신규] 고정수 선택
  pickModeRow: {
    flexDirection: 'row',
    gap: 6,
    marginHorizontal: 10,
    marginTop: 10,
  },
  pickModeBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
  },
  pickModeBtnExcludeActive: {
    backgroundColor: '#dc2626',
    borderColor: '#dc2626',
  },
  pickModeBtnFixedActive: {
    backgroundColor: '#059669',
    borderColor: '#059669',
  },
  pickModeBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#475569',
  },
  pickModeBtnTextActive: {
    color: '#ffffff',
  },
  pickModeGuide: {
    fontSize: 10.5,
    color: '#475569',
    fontWeight: '700',
    marginHorizontal: 12,
    marginTop: 6,
  },
  fixedLottoBall: {
    borderWidth: 3,
    borderColor: '#059669',
    transform: [{ scale: 1.08 }],
  },
  fixedBadge: {
    position: 'absolute',
    top: -6,
    right: -6,
  },
  fixedBadgeText: {
    fontSize: 13,
  },
  winning15Scroll: {
    flex: 1,
    marginVertical: 4,
  },
});