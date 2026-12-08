import { expect, test } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { mergeCodexPaginatedSessionRows } from './codex-paginated-session-rows'

function trackedCodexRow(
  sessionId: string,
  filePath: string,
  onFilePathRead: () => void
): AiVaultSession {
  const row: AiVaultSession = {
    id: filePath,
    executionHostId: 'local',
    agent: 'codex',
    sessionId,
    title: 'Thread',
    cwd: '/home/me/code',
    branch: 'main',
    model: 'gpt-5',
    filePath,
    codexHome: null,
    createdAt: '2026-12-04T05:00:00.000Z',
    updatedAt: '2026-12-04T05:00:00.000Z',
    modifiedAt: '2026-12-04T05:00:00.000Z',
    messageCount: 1,
    totalTokens: 10,
    previewMessages: [{ role: 'user', text: 'hi', timestamp: '2026-12-04T05:00:00.000Z' }],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `codex resume ${sessionId}`,
    subagent: null
  }
  Object.defineProperty(row, 'filePath', {
    enumerable: true,
    get: () => {
      onFilePathRead()
      return filePath
    }
  })
  return row
}

test('skips rollout path parsing for singleton Codex threads at N and 10N', () => {
  for (const count of [100, 1_000]) {
    let filePathReads = 0
    const singletons = Array.from({ length: count }, (_, index) => {
      const hex = index.toString(16).padStart(12, '0')
      const id = `01a2120a-2e07-7000-ac8c-${hex}`
      return trackedCodexRow(
        id,
        `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T05-00-00-${id}.jsonl`,
        () => {
          filePathReads += 1
        }
      )
    })

    expect(mergeCodexPaginatedSessionRows(singletons)).toBe(singletons)
    expect(filePathReads).toBe(0)
  }

  // Control: contested threads still inspect paths and fold.
  let controlReads = 0
  const id = '01a2120a-2e07-7000-ac8c-1611ab34fa49'
  const root = trackedCodexRow(
    id,
    `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T05-00-00-${id}.jsonl`,
    () => {
      controlReads += 1
    }
  )
  const page = trackedCodexRow(
    id,
    `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T06-00-00-${id}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`,
    () => {
      controlReads += 1
    }
  )
  expect(mergeCodexPaginatedSessionRows([page, root])).toHaveLength(1)
  expect(controlReads).toBeGreaterThan(0)
})
