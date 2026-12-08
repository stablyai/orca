import { expect, test } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { mergeCodexPaginatedSessionRows } from './codex-paginated-session-rows'

const THREAD_ID = '01a2120a-2e07-7000-ac8c-1611ab34fa49'
const ROOT_PAGE = `/home/me/.codex/sessions/2026/11/25/rollout-2026-11-25T17-29-46-${THREAD_ID}.jsonl.zst`
const NEXT_PAGE = `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T13-03-29-${THREAD_ID}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`
const REVERT_PAGE = `/home/me/.codex/sessions/2026/12/07/rollout-2026-12-07T14-33-05-${THREAD_ID}_01a24f34-b902-7b40-8dd4-1b544fa779a2.jsonl`
const OTHER_THREAD_PAGE = `/home/me/.codex/sessions/2026/12/05/rollout-2026-12-05T00-00-00-01a2120a-0000-7000-8000-000000000000.jsonl`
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
    title: 'Seeded paginated thread',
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
    previewMessages:
      messageCount > 0
        ? [{ role: 'user', text: `page ${messageCount}`, timestamp: updatedAt }]
        : [],
    lastUserPrompt: messageCount > 0 ? `page ${messageCount}` : null,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `codex resume ${THREAD_ID}`,
    subagent: null,
    ...overrides
  }
}

test('folds a paginated Codex thread into one row anchored at its first rollout', () => {
  const other = codexPage(OTHER_THREAD_PAGE, '2026-12-05T00:00:00.000Z', 2, {
    sessionId: '01a2120a-0000-7000-8000-000000000000'
  })
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332, { totalTokens: 569_458_068 })
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, { totalTokens: 585_432_104 })
  // A revert opens a page holding only session_meta; it is newest but has no conversation.
  const revert = codexPage(REVERT_PAGE, '2026-12-07T14:33:05.000Z', 0, { totalTokens: 0 })

  const rows = mergeCodexPaginatedSessionRows([revert, other, next, root])

  expect(rows).toEqual([
    {
      ...root,
      updatedAt: revert.updatedAt,
      modifiedAt: revert.modifiedAt,
      messageCount: 357,
      totalTokens: 585_432_104,
      previewMessages: next.previewMessages,
      previewMessagesTruncated: true,
      lastUserPrompt: next.lastUserPrompt
    },
    other
  ])
})

test('keeps pages apart across hosts, WSL namespaces, agents and non-rollout files', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 4)
  const rows = [
    root,
    codexPage(WSL_NEXT_PAGE, '2026-12-04T08:38:43.193Z', 3),
    codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 3, { executionHostId: 'ssh:box' }),
    codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 3, { agent: 'claude' }),
    codexPage('/home/me/.codex/sessions/legacy.jsonl', '2026-12-04T08:38:43.193Z', 3)
  ]

  expect(mergeCodexPaginatedSessionRows(rows)).toBe(rows)
})
