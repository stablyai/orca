import type {
  AgentSessionRewindFork,
  AgentSessionRewindRecord
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalRewindCut } from '../../agent-session-journal/journal-domain-rewind-cut'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'

export type PrepareStructuredRewind = (input: {
  sessionId: string
  fence: number
  beforeTurnId: string
}) => Promise<
  | { ok: true; revert: NonNullable<AgentSessionRewindRecord['providerRevert']> }
  | { ok: false; reason: AgentSessionRewindReason }
>

/** Where a fork rewind cuts: Claude names the removed message; Pi lists the prompts it removes. */
export type StructuredRewindForkTarget = Extract<
  JournalRewindCut,
  { beforeMessage: unknown }
>['beforeMessage']

export type ForkStructuredRewind = (input: {
  record: AgentSessionRecord
  fence: number
  beforeMessage: StructuredRewindForkTarget
  rewindOperationId: string
}) => Promise<
  { ok: true; fork: AgentSessionRewindFork } | { ok: false; reason: AgentSessionRewindReason }
>
