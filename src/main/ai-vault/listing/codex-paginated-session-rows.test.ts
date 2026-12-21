import { expect, test } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../structured-sessions/structured-session-ownership'
import {
  codexConversationPage,
  mergeCodexPaginatedSessionRows
} from './codex-paginated-session-rows'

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
    resumeCommand: `cd '/home/me/code' && codex resume ${THREAD_ID}`,
    subagent: null,
    ...overrides
  }
}

test('folds a paginated Codex thread into one row anchored at its first rollout', () => {
  const other = codexPage(OTHER_THREAD_PAGE, '2026-12-05T00:00:00.000Z', 2, {
    sessionId: '01a2120a-0000-7000-8000-000000000000'
  })
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 332, { totalTokens: 569_458_068 })
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25, {
    totalTokens: 585_432_104,
    cwd: '/home/me/moved',
    branch: 'feature',
    model: 'gpt-5.1',
    resumeCommand: `cd '/home/me/moved' && codex resume ${THREAD_ID}`
  })
  // A revert opens a page holding only session_meta; it is newest but has no conversation.
  const revert = codexPage(REVERT_PAGE, '2026-12-07T14:33:05.000Z', 0, {
    totalTokens: 0,
    cwd: '/home/me/moved',
    branch: null,
    model: null,
    resumeCommand: `cd '/home/me/moved' && codex resume ${THREAD_ID}`
  })

  const rows = mergeCodexPaginatedSessionRows([revert, other, next, root])
  expect(codexConversationPage(rows[0])).toBe(revert)

  expect(rows).toEqual([
    {
      id: ROOT_PAGE,
      executionHostId: 'local',
      agent: 'codex',
      sessionId: THREAD_ID,
      title: 'Seeded paginated thread',
      cwd: '/home/me/moved',
      branch: 'feature',
      model: 'gpt-5.1',
      filePath: ROOT_PAGE,
      codexHome: '/home/me/.codex',
      createdAt: '2026-11-25T09:29:46.833Z',
      updatedAt: '2026-12-07T14:33:05.000Z',
      modifiedAt: '2026-12-07T14:33:05.000Z',
      messageCount: 357,
      totalTokens: 585_432_104,
      previewMessages: [{ role: 'user', text: 'page 25', timestamp: '2026-12-04T08:38:43.193Z' }],
      previewMessagesTruncated: true,
      lastUserPrompt: 'page 25',
      queuedMessageCount: 0,
      subagentTranscriptCount: 0,
      resumeCommand: `cd '/home/me/moved' && codex resume ${THREAD_ID}`,
      subagent: null
    },
    other
  ])
})

test('marks mid-thread previews truncated when the root rollout is outside the scan window', () => {
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 25)
  const revert = codexPage(REVERT_PAGE, '2026-12-07T14:33:05.000Z', 0, { totalTokens: 0 })

  const [merged] = mergeCodexPaginatedSessionRows([revert, next])

  expect(merged?.filePath).toBe(NEXT_PAGE)
  expect(merged?.previewMessages).toEqual(next.previewMessages)
  expect(merged?.previewMessagesTruncated).toBe(true)
})

test('preserves untruncated root preview when only an empty revert page follows it', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 3)
  const revert = codexPage(REVERT_PAGE, '2026-12-07T14:33:05.000Z', 0, { totalTokens: 0 })

  const [merged] = mergeCodexPaginatedSessionRows([revert, root])

  expect(merged?.previewMessages).toEqual(root.previewMessages)
  expect(merged?.previewMessagesTruncated).toBeUndefined()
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

test('accounts folded Codex pages in hiddenRowCount only when listsChatOnce is enabled', () => {
  const root = codexPage(ROOT_PAGE, '2026-12-04T05:03:27.783Z', 5)
  const next = codexPage(NEXT_PAGE, '2026-12-04T08:38:43.193Z', 3)
  const base = { sessions: [next, root], issues: [], scannedAt: '2026-12-07T00:00:00.000Z' }

  const folded = projectStructuredAiVaultSessions(base, OPENS_EVERY_STRUCTURED_CHAT, true)
  expect(folded.sessions).toHaveLength(1)
  expect(folded.hiddenRowCount).toBe(1)

  const legacy = projectStructuredAiVaultSessions(base, OPENS_EVERY_STRUCTURED_CHAT, false)
  expect(legacy).toBe(base)
})

test('rebuilds cross-home moved resumeCommand for a remote host using remote platform quoting', () => {
  const winRoot = codexPage(
    `C:\\Users\\me\\.codex\\sessions\\2026\\11\\25\\rollout-2026-11-25T17-29-46-${THREAD_ID}.jsonl`,
    '2026-12-04T05:03:27.783Z',
    5,
    {
      executionHostId: 'runtime:win-box',
      cwd: 'C:\\repo\\old',
      codexHome: 'C:\\Users\\me\\.orca\\codex-accounts\\a\\home',
      resumeCommand: `cmd /d /s /c "cd /d \\"C:\\repo\\old\\" && set \\"CODEX_HOME=C:\\Users\\me\\.orca\\codex-accounts\\a\\home\\" && codex resume \\"${THREAD_ID}\\""`
    }
  )
  const winNext = codexPage(
    `C:\\Users\\me\\.codex\\sessions\\2026\\12\\04\\rollout-2026-12-04T13-03-29-${THREAD_ID}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`,
    '2026-12-04T08:38:43.193Z',
    3,
    {
      executionHostId: 'runtime:win-box',
      cwd: 'C:\\repo\\moved',
      codexHome: null,
      resumeCommand: `cmd /d /s /c "cd /d \\"C:\\repo\\moved\\" && codex resume \\"${THREAD_ID}\\""`
    }
  )

  const [merged] = mergeCodexPaginatedSessionRows([winNext, winRoot])

  expect(merged?.resumeCommand).toBe(
    `cmd /d /s /c "cd /d ""C:\\repo\\moved"" && set ""CODEX_HOME=C:\\Users\\me\\.orca\\codex-accounts\\a\\home"" && codex resume ""${THREAD_ID}"""`
  )
})
