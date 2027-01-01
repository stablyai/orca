import type {
  AgentSessionPromptSuggestion,
  AgentSessionSuggestionFeedback,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import { recordSuggestionFeedback } from '../../../prompt-suggestions/prediction-report'
import type { Subscriber } from './agent-session-subscribe-input'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'

type PromptSuggestionDeliveryPort = {
  subscribers: (sessionId: string) => readonly Subscriber[]
  send: (subscriber: Subscriber, event: () => AgentSessionSubscribeEvent) => void
  now: () => number
  /** The session gained its first, or lost its last, subscriber that shows suggestions. */
  onInterestChanged: (sessionId: string, wanted: boolean) => void
}

const interested = (subscriber: Subscriber) =>
  subscriber.showsPromptSuggestions &&
  subscriber.liveTextShown !== false &&
  subscriber.suggestionsReady !== false

type SuggestionReceipt = {
  id: string
  displayed?: boolean
  accepted?: boolean
}

const RECENT_RECEIPTS_PER_SESSION = 8

/** Each session's latest suggestion, sent only to subscribers that show suggestions. */
export class AgentSessionPromptSuggestionDelivery {
  private readonly bySession = new Map<string, AgentSessionPromptSuggestion>()
  // A send can clear the draft before its separate acceptance reaches the host. Keep IDs only.
  private readonly receipts = new Map<string, SuggestionReceipt[]>()
  private readonly wanted = new Set<string>()

  constructor(private readonly port: PromptSuggestionDeliveryPort) {}

  publish(sessionId: string, suggestion: AgentSessionPromptSuggestion | null): void {
    // A clear always goes out: a reader may hold one this map already evicted.
    if (suggestion && this.bySession.get(sessionId)?.id === suggestion.id) {
      return
    }
    rememberLatestPerSession(this.bySession, sessionId, suggestion)
    for (const subscriber of this.port.subscribers(sessionId)) {
      this.send(subscriber, suggestion)
    }
  }

  clearAll(): void {
    this.bySession.clear()
    for (const id of this.wanted) {
      this.publish(id, null)
    }
  }

  /** Restates the retained value after the opening frames; a resumed reader may hold a stale one. */
  opened(subscriber: Subscriber): void {
    this.send(subscriber, this.bySession.get(subscriber.sessionId) ?? null)
    this.reconcile(subscriber.sessionId)
  }

  update(
    subscriber: Subscriber,
    visibilityChanged: boolean,
    feedback?: AgentSessionSuggestionFeedback
  ): void {
    if (!subscriber.showsPromptSuggestions) {
      return
    }
    const current = this.bySession.get(subscriber.sessionId)
    const ready = subscriber.suggestionsReady
    if (feedback) {
      subscriber.suggestionsReady = feedback.ready
      if (feedback.displayed || feedback.accepted) {
        for (const receipt of this.receipts.get(subscriber.sessionId) ?? []) {
          const accepted = receipt.id === feedback.accepted && !receipt.accepted
          if (accepted || (receipt.id === feedback.displayed && !receipt.displayed)) {
            recordSuggestionFeedback(!receipt.displayed, accepted)
            receipt.displayed = true
            receipt.accepted ||= accepted
          }
        }
      }
      if (!feedback.ready && current) {
        subscriber.dismissedSuggestionId = current.id
      }
    }
    if (current && (visibilityChanged || ready !== subscriber.suggestionsReady)) {
      this.send(subscriber, current)
    }
    this.reconcile(subscriber.sessionId)
  }

  /** Recounted from the live set, so a subscriber replaced under the same id cannot leave it stale. */
  reconcile(sessionId: string): void {
    const wanted = this.port.subscribers(sessionId).some(interested)
    if (wanted === this.wanted.has(sessionId)) {
      return
    }
    if (wanted) {
      this.wanted.add(sessionId)
    } else {
      this.wanted.delete(sessionId)
    }
    this.port.onInterestChanged(sessionId, wanted)
  }

  private send(subscriber: Subscriber, suggestion: AgentSessionPromptSuggestion | null): void {
    if (!subscriber.showsPromptSuggestions) {
      return
    }
    if (suggestion && subscriber.suggestionsReady === false) {
      subscriber.dismissedSuggestionId = suggestion.id
    }
    const hostNow = this.port.now()
    this.port.send(subscriber, () => {
      const { sessionId } = subscriber
      const promptSuggestion =
        interested(subscriber) && subscriber.dismissedSuggestionId !== suggestion?.id
          ? suggestion
          : null
      if (promptSuggestion) {
        const recent = this.receipts.get(sessionId) ?? []
        if (!recent.some(({ id }) => id === promptSuggestion.id)) {
          rememberLatestPerSession(this.receipts, sessionId, [
            { id: promptSuggestion.id },
            ...recent.slice(0, RECENT_RECEIPTS_PER_SESSION - 1)
          ])
        }
      }
      return {
        type: 'batch',
        sessionId,
        batch: emptyAgentSessionBatch(subscriber.cursor),
        fence: subscriber.fence,
        hostNow,
        promptSuggestion
      }
    })
  }
}
