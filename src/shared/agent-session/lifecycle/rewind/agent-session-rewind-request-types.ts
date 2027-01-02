import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindResult,
  AgentSessionRewindSupport
} from './agent-session-rewind'
import { AGENT_SESSION_REWIND_REASONS } from './agent-session-rewind-reasons'
import type { AgentSessionRewindReason } from './agent-session-rewind-reasons'
import type { AgentSessionWriteFailure } from '../../failures/agent-session-write-failure'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type { AgentJournalMessageItem } from '../../journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'

/** Each sentence a rewind can show; every client words them in its own language. */
export type AgentSessionRewindNotice =
  | AgentSessionRewindReason
  | 'refused'
  | 'unavailable'
  | 'returned-unknown'
  | 'timeout'
  | 'pending'
  | 'files-restore-failed-after-rewind'
  | 'files-restore-partial-after-rewind'
  | 'files-kept-after-rewind'

export function agentSessionRewindReasonNotice(
  reason: string | undefined
): AgentSessionRewindNotice {
  return AGENT_SESSION_REWIND_REASONS.find((value) => value === reason) ?? 'refused'
}

/** Which rewind check refused; `outcome-unknown` whenever nothing proves the rewind did not run. */
export function agentSessionRewindFailureReason(
  failure: AgentSessionWriteFailure
): string | undefined {
  if (failure.kind === 'unconfirmed') {
    return 'outcome-unknown'
  }
  if (failure.kind === 'failed') {
    return undefined
  }
  if (failure.code === 'agent_session_operation_unknown') {
    return 'outcome-unknown'
  }
  if (failure.code === 'structured_agent_session_unsupported') {
    return 'unsupported'
  }
  return failure.details && 'rewindReason' in failure.details
    ? failure.details.rewindReason
    : undefined
}

export type AgentSessionRewindSendOutcome =
  | { kind: 'done'; value: AgentSessionRewindResult }
  | { kind: 'not-done'; failure: AgentSessionWriteFailure }
  /** Unavailable at entry, so nothing was dispatched. */
  | { kind: 'dropped' }

export type AgentSessionRewindInput = {
  sessionId: string
  /** Names the conversation where a session id alone does not (one id on two hosts); the session by default. */
  conversationKey?: string
  /** Captures the issuing view visit; the returned check says whether it still shows. */
  capturePresentation: () => () => boolean
  /** Puts the discarded message back after whatever is typed; absent where there is no composer. */
  returnToComposer?: (itemId: string, message: AgentJournalMessageItem) => void
  /** Called once the discarded message is back in the composer. */
  onMessageReturned?: () => void
  /** Whether the view is shown, and so reading; absent means shown. */
  isVisible?: boolean
  /** The host cuts before a compaction (rewind-compaction.v1); older hosts would keep it. */
  rewindsCompaction?: boolean
  state: StructuredAgentSessionState
  contextFloor?: AgentJournalCursor
  /** Undefined until the host has answered for the current runtime. */
  support: AgentSessionRewindSupport | undefined
  /** The host's in-doubt latch: disables the action, never sending. */
  hostBlockedReason?: AgentSessionRewindReason
  blocked: boolean
  send: (fields: {
    itemId: string
    expectedEpoch: string
    restoreFiles?: boolean
  }) => Promise<AgentSessionRewindSendOutcome>
  /** Read-only file-restore check for a target; absent against hosts without rewind-files.v1. */
  checkCheckpoint?: (
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  notify: {
    error: (text: string, options?: { duration: number }) => void
    message: (text: string) => void
  }
}

export type AgentSessionRewindConfirmAnswer =
  | boolean
  | { confirmed: false }
  | { confirmed: true; restoreFiles?: boolean }

export type AgentSessionRewindSurface = {
  disabledReason: string | null
  eligibleItemIds: ReadonlySet<string>
  /** Compaction row id to the command message whose rewind undoes it. */
  compactionTargets?: ReadonlyMap<string, string>
  checkCheckpoint?: (
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  request: (
    itemId: string,
    confirm: () => Promise<AgentSessionRewindConfirmAnswer>
  ) => Promise<void>
}

/** Whether the message went back; read from the state the user confirmed against. */
export function returnTargetToComposer(input: AgentSessionRewindInput, itemId: string): boolean {
  const target = input.state.items.find((item) => item.itemId === itemId)
  // A command is not a draft: undoing a compaction puts nothing back.
  if (!input.returnToComposer || target?.body.kind !== 'message' || target.body.command) {
    return false
  }
  input.returnToComposer(itemId, target.body)
  return true
}
