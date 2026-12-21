import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { sendStructuredAgentSessionTurn } from '../operations/structured-agent-session-host-mutations'
import type { UsageLimitCutReads } from './structured-agent-session-usage-limit-cold-cuts'
import type { BotUsageLimitFallbackRunner } from '../../../bots/bot-usage-limit-fallback'
import type { MigratedUsageLimitCutRead } from './structured-agent-session-usage-limit-chain'

export type UsageLimitContinueDeps = UsageLimitCutReads & {
  /** Moves a chat to a fallback agent when its provider is out of quota; bot chats only. */
  botFallback?: BotUsageLimitFallbackRunner
  /** Read-only cold lookup that never promotes legacy conversions; used by background cleanup. */
  readMigratedSavedCut?: (
    id: string,
    options?: { signal?: AbortSignal }
  ) => Promise<MigratedUsageLimitCutRead>
  host: Pick<
    HostDeps,
    'usageLimitAutoContinue' | 'logger' | 'launchAccountHome' | 'ephemeralSession'
  > & {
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
   *  old account resets, while a send to it ends that debt in one turn. */
  agentHasOpenWork?: (id: string, fence: number) => Promise<boolean>
  send: (
    params: Parameters<typeof sendStructuredAgentSessionTurn>[2]
  ) => ReturnType<typeof sendStructuredAgentSessionTurn>
  publish: (id: string) => void
  /** Runs after the automatic continue `continueId` was accepted; never rejects. */
  resumeStoppedGoal?: (id: string, continueId: string) => Promise<void>
  /** True while the chat is starting or running a turn; when set, caps the chats a sweep restarts. */
  agentBusy?: (id: string) => boolean
  /** True when the session already owns a live provider child (so continuing spawns no new process). */
  hasLiveAgent?: (id: string) => boolean
  now: () => number
}
