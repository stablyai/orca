import { usableJournalHistoryOrigin } from '../../agent-session-journal/context-epochs/journal-history-origin'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionRewindFork,
  AgentSessionRewindRecord
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { providerItemIdOf } from './structured-rewind-cut'
import { persistRewindRecord } from './structured-rewind-record'

export type PrepareStructuredRewindInput = {
  store: AgentSessionRecordStore
  journal: AgentSessionJournal
  logger: StructuredAgentSessionLogger
  sessionId: string
  fence: number
  record: Pick<AgentSessionRecord, 'providerContextBoundary'>
  rewind: Pick<AgentSessionRewindRecord, 'operationId' | 'callerKey' | 'itemId' | 'expectedEpoch'>
  fork: AgentSessionRewindFork | undefined
  revert: AgentSessionRewindRecord['providerRevert']
  /** Stops a child that may already sit on the fork, so its next start resumes the recorded chat. */
  stopForkedAgent: () => Promise<unknown>
}

/** Save the prepared rewind; once Pi or Claude has forked, any failure before that save stops the agent. */
export async function recordPreparedStructuredRewind(input: PrepareStructuredRewindInput) {
  try {
    return await recordPrepared(input)
  } catch (error) {
    if (input.fork) {
      await input.stopForkedAgent().catch((cause: unknown) =>
        input.logger.warn('agent was not stopped after an unrecorded rewind fork', {
          scope: 'rewind-fork',
          sessionId: input.sessionId,
          error: cause
        })
      )
    }
    throw error
  }
}

async function recordPrepared({
  store,
  journal,
  sessionId,
  fence,
  record,
  rewind,
  fork,
  revert
}: PrepareStructuredRewindInput) {
  const contextFloor = (await journal.reads.rewindTarget(rewind.itemId)).floor
  const prepared: AgentSessionRewindRecord = {
    ...rewind,
    providerItemId: await providerItemIdOf(journal, rewind.itemId),
    phase: 'prepared',
    ...(fork
      ? {
          providerFork: {
            ...fork,
            ...(usableJournalHistoryOrigin(await journal.reads.historyOrigin())?.kind ===
            'native_copy'
              ? {}
              : { coverage: undefined })
          }
        }
      : {}),
    ...(revert ? { providerRevert: revert } : {}),
    ...(contextFloor && record.providerContextBoundary
      ? {
          contextClearOperationId: record.providerContextBoundary.operationId,
          contextClearSequence: contextFloor.sequence
        }
      : {})
  }
  await persistRewindRecord(store, sessionId, fence, prepared)
  return { prepared, contextFloor }
}
