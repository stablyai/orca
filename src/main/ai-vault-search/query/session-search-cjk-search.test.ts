import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SessionSearchScope } from './session-search-engine-types'
import {
  addSyntheticSession,
  openSessionSearchHarness,
  type SessionSearchHarness
} from './session-search-engine-test-fixture'

let index: SessionSearchHarness

beforeEach(async () => {
  index = await openSessionSearchHarness('ss-cjk')
})

afterEach(async () => {
  await index.close()
})

function seed(texts: Record<number, string>): void {
  for (const [id, text] of Object.entries(texts)) {
    addSyntheticSession(index.db, { id: Number(id), text })
  }
}

function hits(query: string, scope: SessionSearchScope = 'all'): Record<string, string> {
  const response = index.engine.search({ query, scope, limit: 20 })
  return Object.fromEntries(response.hits.map((hit) => [hit.sessionId, hit.evidence!.snippet]))
}

it('matches CJK and glued ASCII substrings inside unspaced runs', () => {
  seed({
    1: '整理浙小智工作计划',
    2: '用浙小智API接口和React写',
    3: '東京都は日本の首都です',
    4: '설정을 변경했습니다'
  })
  expect(Object.keys(hits('浙小智'))).toEqual(['1', '2'])
  expect(Object.keys(hits('工作'))).toEqual(['1'])
  expect(Object.keys(hits('智'))).toEqual(['1', '2'])
  expect(Object.keys(hits('浙小智API'))).toEqual(['2'])
  expect(Object.keys(hits('react'))).toEqual(['2'])
  expect(Object.keys(hits('東京'))).toEqual(['3'])
  expect(Object.keys(hits('설정'))).toEqual(['4'])
})

it('does not spell-correct a CJK query into an unrelated run', () => {
  seed({ 1: '整理浙小智工作计划', 2: '整理浙小智工作计划' })
  const response = index.engine.search({ query: '整理浙小智工作计划书' })
  expect([response.planner.route, response.hits.length]).toEqual(['or', 0])
})

it('does not bridge punctuation, spaces, or a typed separator', () => {
  seed({ 1: '浙小，智工', 2: '甲、乙', 3: '浙小智工' })
  expect(Object.keys(hits('小智'))).toEqual(['3'])
  expect(Object.keys(hits('甲乙'))).toEqual([])
  expect(hits('')).toEqual({})
})

it('matches a decomposed Hangul query against a standalone composed word', () => {
  seed({ 1: '한 번' })
  expect(Object.keys(hits('한'.normalize('NFD')))).toEqual(['1'])
})

it('keeps tool rows out of conversation-scope CJK matches', () => {
  addSyntheticSession(index.db, { id: 1, text: '整理浙小智工作计划' })
  addSyntheticSession(index.db, { id: 2, text: '整理浙小智工作计划', role: 'tool' })
  expect(Object.keys(hits('浙小智', 'conversation'))).toEqual(['1'])
})

it('highlights CJK hits in readable prose instead of shadow tokens', () => {
  seed({
    1: '整理浙小智工作计划',
    2: '用React写一个API接口',
    3: '打开docs/浙小智-计划.md看看',
    4: `${'𠀋'.repeat(40)}浙小智${'𠀋'.repeat(200)}`,
    5: '用café写'
  })
  expect(hits('浙小智')['1']).toBe('整理[[浙小智]]工作计划')
  expect(hits('react')['2']).toBe('用[[React]]写一个API接口')
  expect(hits('docs/浙小智-计划.md')['3']).toBe('打开[[docs/浙小智-计划.md]]看看')
  expect(hits('浙小智')['4']).toBe(`…${'𠀋'.repeat(32)}[[浙小智]]${'𠀋'.repeat(105)}…`)
  expect(hits('cafe')['5']).toBe('用café写')
})
