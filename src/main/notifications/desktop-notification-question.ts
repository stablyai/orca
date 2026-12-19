import type { AgentSessionTurnCompletion } from '../../shared/agent-session/view/agent-session-turn-completion-wire'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { agentSessionScopeKey } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isStructuredAttentionOrigin,
  type StructuredAttentionOrigin
} from '../../shared/agent-session/view/agent-session-attention'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import type { JournalStatusState } from '../native-chat/agent-session-journal/journal-status-state'

type LocalPreview = {
  owner: DesktopQuestion
  turnId?: string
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

// One slot per live feed baseline. A rewind or closed chat must release its pending alert.
export class DesktopQuestion {
  private id?: string

  clear(): void {
    if (this.id) {
      const current = pending.get(this.id)
      if (current?.owner === this) {
        clearTimeout(current.timeout)
        pending.delete(this.id)
      }
      this.id = undefined
    }
  }

  observe(
    sessionId: string,
    scope: StructuredAttentionOrigin['scope'],
    cursor: StructuredAttentionOrigin['journalCursor'],
    state: JournalStatusState,
    raised: readonly string[],
    settled: { completion: AgentSessionTurnCompletion } | null
  ): void {
    const question = state.desktopQuestion
    if (!process.versions.electron || (question === undefined && !this.id)) {
      return
    }
    const id = key(scope, sessionId)
    const previous = this.id === id ? pending.get(id) : undefined
    const promptId = state.pendingPromptIds[0]
    const source = promptId
      ? state.summary.awaitsBlockingQuestion?.text
      : state.summary.lastAssistantMessage
    if (question === undefined || !source || state.quiet || state.turnFailure) {
      this.clear()
      return
    }
    // Metadata-only updates emit no new edge. Keep its original cursor and expiry while
    // macOS checks permission, including an explicit null that hides the preceding reply.
    const request = state.latestRequest
    if (
      !settled &&
      !promptId &&
      previous?.cause.kind === 'completion' &&
      previous.cursor.epoch === cursor.epoch &&
      request?.kind === 'turn' &&
      request.id === previous.cause.requestId &&
      request.turnState === 'completed' &&
      request.outcome === 'success' &&
      state.summary.status === 'idle' &&
      state.summary.turnOutcome === 'success' &&
      !state.owesWork &&
      previous.source === source &&
      previous.question === question
    ) {
      return
    }
    // A held prompt retains its original cursor. A revision can even share the same clipped prefix.
    if (
      promptId &&
      !raised.includes(promptId) &&
      previous?.cause.kind === 'prompt' &&
      previous.cause.promptId === promptId &&
      previous.turnId === request?.id &&
      previous.cursor.epoch === cursor.epoch
    ) {
      previous.source = source
      previous.question = question
      return
    }
    this.clear()
    const end = settled?.completion
    let cause: StructuredAttentionOrigin['cause']
    if (promptId && raised.includes(promptId)) {
      cause = { kind: 'prompt', promptId }
    } else if (!promptId && end?.outcome === 'success' && !end.awaitingUser && !end.quiet) {
      cause = { kind: 'completion', requestId: end.turnId }
    } else {
      return
    }
    pending.get(id)?.owner.clear()
    if (pending.size >= 64) {
      pending.values().next().value?.owner.clear()
    }
    this.id = id
    pending.set(id, {
      owner: this,
      turnId: request?.id,
      cursor,
      cause,
      source,
      question,
      timeout: setTimeout(() => this.clear(), 60_000).unref()
    })
  }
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
  match.owner.clear()
  return match.question
}
