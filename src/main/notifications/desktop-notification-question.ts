import type { AgentSessionTurnCompletion } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { agentSessionScopeKey } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isStructuredAttentionOrigin,
  type StructuredAttentionOrigin
} from '../../shared/agent-session/view/agent-session-attention'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'

type LocalPreview = {
  cursor: StructuredAttentionOrigin['journalCursor']
  cause: StructuredAttentionOrigin['cause']
  source: string
  question: string | null
  timeout: NodeJS.Timeout
}

// Keep just the current event per chat, without putting extra reply text on the wire.
const pending = new Map<string, LocalPreview>()

function key(scope: StructuredAttentionOrigin['scope'], sessionId: string): string {
  return JSON.stringify([agentSessionScopeKey(scope), scope.workspaceKind, sessionId])
}

function discard(id: string): void {
  const match = pending.get(id)
  if (match) {
    pending.delete(id)
    clearTimeout(match.timeout)
  }
}

export function rememberDesktopQuestion(
  sessionId: string,
  scope: StructuredAttentionOrigin['scope'],
  cursor: StructuredAttentionOrigin['journalCursor'],
  state: {
    desktopQuestion?: string | null
    pendingPromptIds: readonly string[]
    summary: { lastAssistantMessage?: string; awaitsBlockingQuestion?: { text: string } }
  },
  raised: readonly string[],
  settled: { completion: AgentSessionTurnCompletion } | null
): void {
  const question = state.desktopQuestion
  if (!process.versions.electron || (question === undefined && !pending.size)) {
    return
  }
  const id = key(scope, sessionId)
  const previous = pending.get(id)
  const promptId = state.pendingPromptIds[0]
  const source = promptId
    ? state.summary.awaitsBlockingQuestion?.text
    : state.summary.lastAssistantMessage
  if (question === undefined || !source) {
    discard(id)
    return
  }
  // A held prompt retains its original cursor. A revision can even share the same clipped prefix.
  if (
    promptId &&
    !raised.includes(promptId) &&
    previous?.cause.kind === 'prompt' &&
    previous.cause.promptId === promptId &&
    previous.cursor.epoch === cursor.epoch
  ) {
    previous.source = source
    previous.question = question
    return
  }
  discard(id)
  const end = settled?.completion
  let cause: StructuredAttentionOrigin['cause']
  if (promptId && raised.includes(promptId)) {
    cause = { kind: 'prompt', promptId }
  } else if (!promptId && end?.outcome === 'success' && !end.awaitingUser && !end.quiet) {
    cause = { kind: 'completion', requestId: end.turnId }
  } else {
    return
  }
  const oldest = pending.keys().next().value
  if (pending.size >= 64 && oldest !== undefined) {
    discard(oldest)
  }
  pending.set(id, {
    cursor,
    cause,
    source,
    question,
    timeout: setTimeout(() => pending.delete(id), 60_000).unref()
  })
}

export function takeDesktopQuestion(args: NotificationDispatchRequest): string | null | undefined {
  const origin = args.structuredOrigin
  if (
    !pending.size ||
    args.source !== 'agent-task-complete' ||
    args.surface !== 'agent-session' ||
    args.executionHost ||
    !args.mobileDeliveredByHost ||
    args.agentRepliesInSlack ||
    args.agentFailure ||
    !isStructuredAttentionOrigin(origin) ||
    args.worktreeId !== origin.scope.workspaceId ||
    args.paneKey !== chatPaneKey(origin.sessionId)
  ) {
    return undefined
  }
  const id = key(origin.scope, origin.sessionId)
  const match = pending.get(id)
  if (
    !match ||
    match.cursor.epoch !== origin.journalCursor.epoch ||
    match.cursor.sequence !== origin.journalCursor.sequence
  ) {
    return undefined
  }
  const { cause } = origin
  if (cause.kind === 'prompt') {
    if (
      match.cause.kind !== 'prompt' ||
      match.cause.promptId !== cause.promptId ||
      !args.agentPendingPrompt ||
      !('question' in args.agentPendingPrompt) ||
      args.agentPendingPrompt.question !== match.source
    ) {
      return undefined
    }
  } else if (
    match.cause.kind !== 'completion' ||
    match.cause.requestId !== cause.requestId ||
    args.agentTurnOutcome !== 'success' ||
    args.agentPendingPrompt ||
    args.agentLastAssistantMessage !== match.source
  ) {
    return undefined
  }
  discard(id)
  return match.question
}
