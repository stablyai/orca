import type { AgentSessionTurnCompletion } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { agentSessionScopeKey } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isStructuredAttentionOrigin,
  type StructuredAttentionOrigin
} from '../../shared/agent-session/view/agent-session-attention'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'

// Bridge the local host edge and its desktop dispatch without putting more reply text on the wire.
const pending = new Map<string, { question: string; timeout: NodeJS.Timeout }>()

function key({ scope, sessionId, cause, journalCursor }: StructuredAttentionOrigin): string {
  return JSON.stringify([
    agentSessionScopeKey(scope),
    scope.workspaceKind,
    sessionId,
    cause.kind,
    cause.kind === 'prompt' ? cause.promptId : cause.requestId,
    journalCursor.epoch,
    journalCursor.sequence
  ])
}

function take(id: string): string | undefined {
  const match = pending.get(id)
  if (match) {
    pending.delete(id)
    clearTimeout(match.timeout)
  }
  return match?.question
}

export function rememberDesktopQuestion(
  sessionId: string,
  scope: StructuredAttentionOrigin['scope'],
  journalCursor: StructuredAttentionOrigin['journalCursor'],
  state: { desktopQuestion?: string; pendingPromptIds: readonly string[] },
  raised: readonly string[],
  settled: { completion: AgentSessionTurnCompletion } | null
): void {
  const question = state.desktopQuestion
  if (!question || !process.versions.electron) {
    return
  }
  const promptId = state.pendingPromptIds[0]
  const end = settled?.completion
  let cause: StructuredAttentionOrigin['cause']
  if (promptId && raised.includes(promptId)) {
    cause = { kind: 'prompt', promptId }
  } else if (!promptId && end?.outcome === 'success' && !end.awaitingUser && !end.quiet) {
    cause = { kind: 'completion', requestId: end.turnId }
  } else {
    return
  }
  const id = key({ sessionId, scope, journalCursor, cause })
  take(id)
  const oldest = pending.keys().next().value
  if (pending.size >= 64 && oldest !== undefined) {
    take(oldest)
  }
  pending.set(id, { question, timeout: setTimeout(() => pending.delete(id), 60_000).unref() })
}

export function takeDesktopQuestion(args: NotificationDispatchRequest): string | undefined {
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
  if (origin.cause.kind === 'prompt') {
    if (!args.agentPendingPrompt || !('question' in args.agentPendingPrompt)) {
      return undefined
    }
  } else if (
    args.agentTurnOutcome !== 'success' ||
    args.agentPendingPrompt ||
    !args.agentLastAssistantMessage
  ) {
    return undefined
  }
  return take(key(origin))
}
