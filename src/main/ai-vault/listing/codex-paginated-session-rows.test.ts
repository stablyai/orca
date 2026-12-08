import { expect, test } from 'vitest'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  carryOverUnconfirmedWslSessions,
  resetAiVaultWslSessionCarryover
} from './ai-vault-wsl-session-carryover'
import { mergeCodexPaginatedSessionRows } from './codex-paginated-session-rows'

const THREAD_ID = '01a2120a-2e07-7000-ac8c-1611ab34fa49'
const ROOT_PAGE = `/home/me/.codex/sessions/2026/11/25/rollout-2026-11-25T17-29-46-${THREAD_ID}.jsonl`
const NEXT_PAGE = `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T13-03-29-${THREAD_ID}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`
const LATEST_PAGE = `/home/me/.codex/sessions/2026/12/07/rollout-2026-12-07T14-33-05-${THREAD_ID}_01a24f34-b902-7b40-8dd4-1b544fa779a2.jsonl`
const ZST_ROOT_PAGE = `/home/me/.codex/sessions/2026/11/25/rollout-2026-11-25T17-29-46-${THREAD_ID}.jsonl.zst`
const WSL_ROOT_PAGE = `\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex\\sessions\\2026\\11\\25\\rollout-2026-11-25T17-29-46-${THREAD_ID}.jsonl`
const WSL_NEXT_PAGE = `\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex\\sessions\\2026\\12\\04\\rollout-2026-12-04T13-03-29-${THREAD_ID}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`

function codexPage(
  filePath: string,
  updatedAt: string,
  messageCount: number,
  overrides: Partial<AiVaultSession> = {}
): AiVaultSession {
  return {
    id: filePath,
    executionHostId: 'local',
    agent: 'codex',
    sessionId: THREAD_ID,
    title: '你能分析出当前工程打包后安装的时候为什么很慢吗',
    cwd: '/home/me/code',
    branch: 'main',
    model: 'gpt-5',
    filePath,
    codexHome: '/home/me/.codex',
    createdAt: '2026-11-25T09:29:46.833Z',
    updatedAt,
    modifiedAt: updatedAt,
    messageCount,
    totalTokens: messageCount * 10,
    previewMessages: [{ role: 'user', text: `page ${messageCount}`, timestamp: updatedAt }],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `codex resume ${THREAD_ID}`,
    subagent: null,
    ...overrides
  }
}

function resultWith(sessions: AiVaultSession[]): AiVaultListResult {
  return { sessions, issues: [], scannedAt: '2026-12-07T00:00:00.000Z' }
}

test('lists one row per paginated Codex thread, anchored at its first page', () => {
  // Codex writes cumulative token usage in each page's token_count records.
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332, {
    totalTokens: 569_458_068
  })
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, {
    totalTokens: 585_432_104
  })

  const merged = mergeCodexPaginatedSessionRows(resultWith([next, root]))

  expect(merged.sessions).toEqual([
    {
      ...root,
      updatedAt: next.updatedAt,
      modifiedAt: next.modifiedAt,
      messageCount: 357,
      totalTokens: 585_432_104,
      previewMessages: next.previewMessages,
      previewMessagesTruncated: true
    }
  ])
  expect(merged.hiddenRowCount).toBe(1)
})

test('keeps the merged row where the newest page was sorted', () => {
  const unrelated = codexPage(
    '/home/me/.codex/sessions/2026/12/07/rollout-2026-12-07T14-33-05-01a240cd-65c9-7713-9d0e-41d168aca0f6.jsonl',
    '2026-12-07T00:00:00.000Z',
    3,
    {
      sessionId: '01a240cd-65c9-7713-9d0e-41d168aca0f6'
    }
  )
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25)

  const merged = mergeCodexPaginatedSessionRows(resultWith([unrelated, next, root]))

  expect(merged.sessions.map((session) => session.filePath)).toEqual([
    unrelated.filePath,
    root.filePath
  ])
})

test('keeps the last real preview when the newest rollout only records a continuation', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332, {
    totalTokens: 569_458_068
  })
  // Codex can split a thread at a revert with a newest file that holds no messages.
  const empty = codexPage(NEXT_PAGE, '2026-12-07T09:00:00.000Z', 0, { previewMessages: [] })

  const merged = mergeCodexPaginatedSessionRows(resultWith([empty, root]))

  expect(merged.sessions).toEqual([
    expect.objectContaining({
      updatedAt: empty.updatedAt,
      messageCount: 332,
      totalTokens: 569_458_068,
      previewMessages: root.previewMessages,
      previewMessagesTruncated: false
    })
  ])
})

test('keeps the newest page prompt when the newest rollout has none', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332, { lastUserPrompt: 'A' })
  const middle = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, { lastUserPrompt: 'B' })
  const empty = codexPage(LATEST_PAGE, '2026-12-07T09:00:00.000Z', 0, { previewMessages: [] })

  const merged = mergeCodexPaginatedSessionRows(resultWith([empty, middle, root]))

  expect(merged.sessions[0]?.lastUserPrompt).toBe('B')
})

test('marks a preview truncated when the scan starts mid-thread', () => {
  const older = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, { previewMessages: [] })
  const newest = codexPage(LATEST_PAGE, '2026-12-07T09:00:00.000Z', 3)

  const merged = mergeCodexPaginatedSessionRows(resultWith([newest, older]))

  expect(merged.sessions[0]?.filePath).toBe(LATEST_PAGE)
  expect(merged.sessions[0]?.previewMessagesTruncated).toBe(true)
})

test('anchors an archived .jsonl.zst root rollout', () => {
  const root = codexPage(ZST_ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25)

  const merged = mergeCodexPaginatedSessionRows(resultWith([next, root]))

  expect(merged.sessions).toEqual([
    expect.objectContaining({
      id: root.id,
      filePath: ZST_ROOT_PAGE,
      createdAt: root.createdAt,
      updatedAt: next.updatedAt,
      messageCount: 357
    })
  ])
  expect(merged.hiddenRowCount).toBe(1)
})

test('keeps native and WSL rollouts of one thread apart', () => {
  const native = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
  const wsl = codexPage(WSL_ROOT_PAGE, '2026-12-04T08:38:43.193Z', 25)

  const merged = mergeCodexPaginatedSessionRows(resultWith([native, wsl]))

  expect(merged.sessions).toHaveLength(2)
  expect(merged.hiddenRowCount).toBeUndefined()
})

test('carried WSL pages keep their hidden-row count', () => {
  resetAiVaultWslSessionCarryover()
  const wslNext = codexPage(WSL_NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25)
  const wslRoot = codexPage(WSL_ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
  // The confirmed scan stores raw WSL pages; the next unconfirmed scan carries them, then folds.
  carryOverUnconfirmedWslSessions('scope', resultWith([wslRoot, wslNext]), true)
  const carried = carryOverUnconfirmedWslSessions('scope', resultWith([]), false)

  const merged = mergeCodexPaginatedSessionRows(carried)

  expect(merged.sessions).toHaveLength(1)
  expect(merged.hiddenRowCount).toBe(1)
  resetAiVaultWslSessionCarryover()
})

test('does not merge other agents, hosts, threads, or non-rollout rows', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
  const otherHost = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, {
    executionHostId: 'runtime:other'
  })
  const otherThread = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, {
    sessionId: '01a240cd-65c9-7713-9d0e-41d168aca0f6',
    filePath: NEXT_PAGE.replace(THREAD_ID, '01a240cd-65c9-7713-9d0e-41d168aca0f6')
  })
  const journal = codexPage(
    '/home/me/Library/Application Support/orca/chats.db#oracle',
    '2026-12-04T08:38:43.193Z',
    2
  )
  const claude = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, { agent: 'claude' })
  const sessions = [root, otherHost, otherThread, journal, claude]

  expect(mergeCodexPaginatedSessionRows(resultWith(sessions))).toEqual(resultWith(sessions))
})

test('merging twice keeps one row and does not inflate the hidden count', () => {
  const once = mergeCodexPaginatedSessionRows(
    resultWith([
      codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25),
      codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332)
    ])
  )

  expect(mergeCodexPaginatedSessionRows(once)).toEqual(once)
})
