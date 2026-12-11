// Perf contract for PR #59430: Codex pagination folding must skip rollout-path parsing for
// singleton threads, parse each contested page's path and timestamp once on cold passes, and
// skip re-folding unchanged cached session arrays on repeat projections.
import { expect, test } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { mergeCodexPaginatedSessionRows } from './codex-paginated-session-rows'

type ReadCounts = { filePath: number; updatedAt: number }

function trackedCodexRow(
  sessionId: string,
  filePath: string,
  updatedAt: string,
  counts: ReadCounts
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
    updatedAt,
    modifiedAt: updatedAt,
    messageCount: 1,
    totalTokens: 10,
    previewMessages: [{ role: 'user', text: 'hi', timestamp: updatedAt }],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `codex resume ${sessionId}`,
    subagent: null
  }
  Object.defineProperty(row, 'filePath', {
    enumerable: true,
    get: () => {
      counts.filePath += 1
      return filePath
    }
  })
  Object.defineProperty(row, 'updatedAt', {
    enumerable: true,
    get: () => {
      counts.updatedAt += 1
      return updatedAt
    }
  })
  return row
}

test('skips rollout path parsing for singleton Codex threads at N and 10N', () => {
  for (const count of [100, 1_000]) {
    const counts: ReadCounts = { filePath: 0, updatedAt: 0 }
    const singletons = Array.from({ length: count }, (_, index) => {
      const hex = index.toString(16).padStart(12, '0')
      const id = `01a2120a-2e07-7000-ac8c-${hex}`
      return trackedCodexRow(
        id,
        `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T05-00-00-${id}.jsonl`,
        '2026-12-04T05:00:00.000Z',
        counts
      )
    })

    expect(mergeCodexPaginatedSessionRows(singletons)).toBe(singletons)
    expect(counts).toEqual({ filePath: 0, updatedAt: 0 })
  }
})

test('parses contested page paths and timestamps once on cold pass and zero times on cached repeat', () => {
  for (const threads of [100, 1_000]) {
    const counts: ReadCounts = { filePath: 0, updatedAt: 0 }
    const rows: AiVaultSession[] = []
    for (let index = 0; index < threads; index += 1) {
      const hex = index.toString(16).padStart(12, '0')
      const id = `01a2120a-2e07-7000-ac8c-${hex}`
      rows.push(
        trackedCodexRow(
          id,
          `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T07-00-00-${id}_01a24f34-b902-7b40-8dd4-${hex}.jsonl`,
          '2026-12-04T07:00:00.000Z',
          counts
        ),
        trackedCodexRow(
          id,
          `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T06-00-00-${id}_01a23f6f-9eb9-7cc3-b286-${hex}.jsonl`,
          '2026-12-04T06:00:00.000Z',
          counts
        ),
        trackedCodexRow(
          id,
          `/home/me/.codex/sessions/2026/12/04/rollout-2026-12-04T05-00-00-${id}.jsonl`,
          '2026-12-04T05:00:00.000Z',
          counts
        )
      )
    }

    const folded = mergeCodexPaginatedSessionRows(rows)
    expect(folded).toHaveLength(threads)
    // 1 read per page during contested extraction + 1 anchor spread copy per thread.
    expect(counts).toEqual({ filePath: threads * 4, updatedAt: threads * 4 })

    // Repeated projection over the same cached list performs zero re-parsing.
    expect(mergeCodexPaginatedSessionRows(rows)).toBe(folded)
    expect(counts).toEqual({ filePath: threads * 4, updatedAt: threads * 4 })
  }
})
