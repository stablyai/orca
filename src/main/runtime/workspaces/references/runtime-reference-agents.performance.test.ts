import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { openTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-test-harness'
import {
  scaleDirectory,
  scaleRecord
} from '../../agent-session/records/agent-session-scale.test-fixture'
import { conversationRecordReader } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createReferenceAgentIndex } from './runtime-reference-agents'

afterEach(() => vi.useRealTimers())

// #63317 guards against repeated SQLite party reads during reference find.
it('batches party reads while retaining the ordered rows and mailbox verdicts for open chats', async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] })
  const directory = await scaleDirectory()
  await seedTestAgentSessionRecordStore(directory, {
    records: [
      scaleRecord('chat-open'),
      {
        ...scaleRecord('clear-root'),
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          state: 'completed',
          operationId: 'clear-operation',
          callerKey: 'test',
          replacementSessionId: 'clear-next'
        }
      },
      scaleRecord('clear-next'),
      scaleRecord('chat-closed')
    ],
    sessionTabs: ['chat-open', 'clear-next'].map((sessionId) => ({
      tabId: `tab-${sessionId}`,
      sessionId
    }))
  })
  const store = await openTestAgentSessionRecordStore(directory)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index only reads the store and chat liveness from the host.
  setStructuredAgentSessionHost({
    deps: { store },
    hasSession: () => false,
    reads: { agentStarting: () => false }
  } as unknown as StructuredAgentSessionHost)

  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'Worker whose handle was lost'
    })
    db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: mintStructuredWorkerHandle(),
      processIncarnation: structuredWorkerProcessIncarnation('clear-root'),
      creator: { kind: 'system' },
      maxDepth: 50
    })
    const statements = vi.spyOn(db.db, 'prepare')
    const index = createReferenceAgentIndex(
      {
        parts: {
          orchestration: { getOrchestrationFleetAgentStatusSnapshot: () => [] },
          agents: { getAgentProviderSessionRows: () => [] },
          registry: { getTerminalLivenessVerdict: () => null }
        }
      },
      db,
      conversationRecordReader(store)
    )

    expect(
      [...index.values()].flat().map(({ sessionId, mailbox }) => [sessionId, mailbox])
    ).toEqual([
      ['chat-open', 'orca_session_id:chat-open'],
      ['clear-next', undefined]
    ])
    expect(statements).toHaveBeenCalledTimes(1)
  } finally {
    db.close()
  }
})
