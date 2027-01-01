import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { RuntimeNavigationTarget } from '#shared/remote-runtime/session-graph/runtime-navigation'
import type { PaneResumeHint } from '#shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { TabActivationIntent } from '#shared/workspace-layout/tab-groups/tab-activation-intent'

export type MobileSessionTabActivationOptions = {
  /** Whom the activate is for, the caller's (rule 4, teammate-rules.ts). */
  person: TabPerson
  beforeActivate?: (target: { sessionId?: string; worktreeId: string }) => void
  includeAgentSenders?: boolean
  notifyClients?: boolean
  clientNavigationId?: string
  navigation?: RuntimeNavigationTarget
  intent?: TabActivationIntent
  /** The client's saved conversation for the pane; resumed only when the host holds none. */
  resumeHint?: PaneResumeHint
  /** Epoch ms captured when the request entered admission; absent falls back to activateInList. */
  requestedAt?: number
  /** Monotonic in-process request-entry order to break same-millisecond ties. */
  requestedSeq?: number
  /** True when watching another person's list (never a host desktop pick). */
  watched?: boolean
}
