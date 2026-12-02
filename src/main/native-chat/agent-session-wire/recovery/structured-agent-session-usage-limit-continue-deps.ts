import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { sendStructuredAgentSessionTurn } from '../operations/structured-agent-session-host-mutations'
import type { UsageLimitCutReads } from './structured-agent-session-usage-limit-cold-cuts'
import type {
  HostUsageLimitCut,
  MigratedUsageLimitCutRead,
  SwitchReset
} from './structured-agent-session-usage-limit-chain'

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

/** Only called once a retry is due, in the send's admission lane. */
export async function withdrawReleasedWorkerRetry(
  deps: UsageLimitContinueDeps,
  sessionId: string,
  cut: HostUsageLimitCut & SwitchReset & { resetsAt: number; turnEndedAt: number }
): Promise<boolean> {
  if (!deps.host.usageLimitAutoContinue?.releasedAfterCut?.(sessionId, cut.turnEndedAt)) {
    return false
  }
  await deps.host.store.cancelUsageLimitContinue(sessionId, {
    turnItemId: cut.turnItemId,
    resetsAt: cut.resetFromSwitch ? 0 : cut.resetsAt
  })
  deps.publish(sessionId)
  return true
}
