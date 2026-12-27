import type { AgentMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { MuseSessionLogState } from './muse-session-log'

export type MuseApproval = { toolName?: string; toolInput?: unknown }

export type MuseRunningChild = {
  lastHookAt: number
  /** Same meaning as the main agent's `pendingApproval`: only a Notification makes it visible. */
  approval?: MuseApproval
  approvalVisible?: boolean
  inWorkflow?: boolean
  /** Stopped, but its workflow may start another agent, or the main agent has yet to take its result. */
  stopped?: boolean
}

export type MusePaneState = {
  /** Every id a child's hooks carry (session, agent or turn), mapped to the child. Reminders fire even after Stop. */
  childIds: Map<string, string>
  /** Spawned subagents between SubagentStart and SubagentStop. */
  runningChildren: Map<string, MuseRunningChild>
  /** The main agent's last hook, and the child hook the row was last built from; the transcript poll replays their bodies. */
  lastMainHook?: { key: string; turnId?: string }
  publishedChildHook?: string
  /** A child's hook can arrive after its session ended; it must not hold the row again. */
  endedSessionId?: string
  /** Main-agent status as last derived, so restatements keep its clock. */
  mainAgent?: AgentMainAgentStatus
  log?: MuseSessionLogState
  /** Muse emits PermissionRequest for auto-approved calls too; only Notification confirms a visible prompt. */
  pendingApproval?: MuseApproval
}
