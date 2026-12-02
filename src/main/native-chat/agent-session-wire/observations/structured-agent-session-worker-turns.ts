import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import {
  takeOpenedWorkerTurnRecoveries,
  type JournalWorkerTurnRecovery,
  type JournalWorkerTurnRecoveryWrite
} from '../../agent-session-journal/journal-worker-turn-recovery'
import type { StructuredAgentSessionRequestFailure } from './structured-agent-session-request-failures'

type TurnSource = {
  journal: AgentSessionJournal
  epoch: string
  latestTurn?: string
  turnLifetime?: AbortController
}

export function workerTurnAuthority(
  source: TurnSource,
  id: string,
  current: () => boolean
): NonNullable<StructuredAgentSessionRequestFailure['turn']> {
  const { journal } = source
  const superseded =
    source.latestTurn !== undefined && source.latestTurn !== id
      ? AbortSignal.abort()
      : (source.turnLifetime ??= new AbortController()).signal
  return {
    epoch: source.epoch,
    superseded,
    writeRecovery: (operation) => writeWorkerTurnRecovery(journal, operation),
    runIfCurrent: async (run) => {
      if (!superseded.aborted && current()) {
        await journal.readInOrder(() => {
          if (!superseded.aborted && current()) {
            run()
          }
        })
      }
    }
  }
}

export function recoveredWorkerTurnFailures(
  journal: AgentSessionJournal,
  source: TurnSource,
  current: () => boolean,
  onFailure: (failure: StructuredAgentSessionRequestFailure) => void
): void {
  for (const recovery of takeOpenedWorkerTurnRecoveries(journal)) {
    if (recovery.epoch === source.epoch) {
      const id = recovery.turnId
      source.latestTurn = id
      onFailure({
        sessionId: recovery.sessionId,
        agent: journal.identity.agent,
        kind: 'turn',
        outcome: 'failure',
        id,
        turn: workerTurnAuthority(source, id, current),
        recovery,
        read: async () => null
      })
    }
  }
}

async function writeWorkerTurnRecovery(
  journal: AgentSessionJournal,
  operation: JournalWorkerTurnRecoveryWrite
): Promise<boolean> {
  const [saved] = await journal.database.serialize(journal.identity.sessionId, (writer) =>
    writer.effects([{ kind: 'worker-turn-recovery', operation }])
  )
  return saved === true
}

export async function workerTurnRecoveryPage(
  database: AgentSessionJournal['database'],
  after: string
): Promise<JournalWorkerTurnRecovery[]> {
  const result = await database.readers.database({
    kind: 'worker-turn-recovery',
    operation: { after }
  })
  if (result.kind !== 'worker-turn-recovery') {
    throw new Error('journal reader returned no worker turn recovery')
  }
  return result.page.records
}
