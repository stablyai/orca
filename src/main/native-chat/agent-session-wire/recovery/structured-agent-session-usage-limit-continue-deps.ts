import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { sendStructuredAgentSessionTurn } from '../operations/structured-agent-session-host-mutations'
import type { UsageLimitCutReads } from './structured-agent-session-usage-limit-cold-cuts'
import type { MigratedUsageLimitCutRead } from './structured-agent-session-usage-limit-chain'
import type { SystemMemoryLevel } from '../../../memory/system-memory-pressure'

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
      | 'clearUsageLimitContinueCancel'
    >
  }
  serialize: <T>(id: string, run: () => Promise<T>) => Promise<T>
  /** Whether the chat's live agent ran the turn at `fence` and still has open work. A wake-up owed
   *  for a settled task does not count: an agent that never runs it would hold the chat until the
   *  old account resets, while a send to it ends that debt in one turn. With no fence (an
   *  unconfirmed send) the turn's end cannot be told: report open work unless the journal closed. */
  agentHasOpenWork?: (id: string, fence: number | undefined) => Promise<boolean>
  send: (
    params: Parameters<typeof sendStructuredAgentSessionTurn>[2]
  ) => ReturnType<typeof sendStructuredAgentSessionTurn>
  publish: (id: string) => void
  now: () => number
  /** Host memory pressure; a resume is deferred while 'critical' (a failed reading reads 'none'). */
  memoryLevel?: () => SystemMemoryLevel
}
