import { expect, test } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { dedupeScannedSessions, ScannedSessionCollection } from './session-root-dedup'

function devinCopy(filePath: string, messageCount: number, updatedAt: string): AiVaultSession {
  return {
    id: filePath,
    executionHostId: 'local',
    agent: 'devin',
    sessionId: 'shared-session',
    title: 'Devin session',
    cwd: null,
    branch: null,
    model: null,
    filePath,
    codexHome: null,
    createdAt: null,
    updatedAt,
    modifiedAt: updatedAt,
    messageCount,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

const populatedExport = devinCopy(
  '/devin/cli/transcripts/shared-session.json',
  2,
  '2026-01-01T00:00:02.000Z'
)
const emptySqlite = devinCopy(
  '/devin/cli/sessions.db#shared-session',
  0,
  '2026-01-01T00:00:01.000Z'
)
const newerEmptyExport = devinCopy(
  '/devin/cli/agent_logs/shared-session.json',
  0,
  '2026-01-01T00:00:03.000Z'
)

test.each([
  [populatedExport, emptySqlite, newerEmptyExport],
  [populatedExport, newerEmptyExport, emptySqlite],
  [emptySqlite, populatedExport, newerEmptyExport],
  [emptySqlite, newerEmptyExport, populatedExport],
  [newerEmptyExport, populatedExport, emptySqlite],
  [newerEmptyExport, emptySqlite, populatedExport]
])('selects the populated Devin alias in batch and incrementally (order %#)', (...copies) => {
  const incremental = new ScannedSessionCollection()
  for (const copy of copies) {
    incremental.add(copy)
  }

  expect({
    batch: dedupeScannedSessions(copies),
    incremental: [...incremental.values()]
  }).toEqual({ batch: [populatedExport], incremental: [populatedExport] })
})
