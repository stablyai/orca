import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { sendStructuredAgentSessionTurn } from '../operations/structured-agent-session-host-mutations'
import type {
  UsageLimitColdCuts,
  UsageLimitCutReads
} from './structured-agent-session-usage-limit-cold-cuts'
import type { MigratedUsageLimitCutRead } from './structured-agent-session-usage-limit-chain'

/** The cut a person acts on from the card: the session and the identity the host published. */
export type ContinueCut = { sessionId: string; turnItemId: string; resetsAt: number }

/** What one cut's record change needs: the serialized writer, its cold read, and a republish. */
export type UsageLimitCutRecords = {
  serialize: <T>(id: string, run: () => Promise<T>) => Promise<T>
  cold: Pick<UsageLimitColdCuts, 'read'>
  publish: (id: string) => void
}

export type UsageLimitContinueDeps = UsageLimitCutReads & {
  /** Read-only cold lookup that never promotes legacy conversions; used by background cleanup. */
  readMigratedSavedCut?: (
    id: string,
    options?: { signal?: AbortSignal }
  ) => Promise<MigratedUsageLimitCutRead>
  host: Pick<HostDeps, 'usageLimitAutoContinue' | 'logger' | 'launchAccountHome'> & {
    store: Pick<
      AgentSessionRecordStore,
      | 'listVisibleSessionIds'
      | 'getRecord'
      | 'hostId'
      | 'isSessionTabVisible'
      | 'listBackgroundSessionIds'
      | 'isSessionInBackground'
      | 'cancelUsageLimitContinue'
      | 'resumeUsageLimitContinue'
    >
  }
  serialize: <T>(id: string, run: () => Promise<T>) => Promise<T>
  /** Whether the chat's live agent ran the turn at `fence` and still has open work. A wake-up owed
   *  for a settled task does not count: an agent that never runs it would hold the chat until the
   *  old account resets, while a send to it ends that debt in one turn. */
  agentHasOpenWork?: (id: string, fence: number) => Promise<boolean>
  send: (
    params: Parameters<typeof sendStructuredAgentSessionTurn>[2]
  ) => ReturnType<typeof sendStructuredAgentSessionTurn>
  publish: (id: string) => void
  now: () => number
}
