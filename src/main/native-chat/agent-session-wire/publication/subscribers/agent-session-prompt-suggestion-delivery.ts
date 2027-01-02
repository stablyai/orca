import type {
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { Subscriber } from './agent-session-subscribe-input'
import {
  saveUpdateSuggestions,
  suggestionPosition,
  takeUpdateSuggestions,
  type SuggestionJournal,
  type SavedSuggestion
} from './agent-session-prompt-suggestion-update'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'

type PromptSuggestionDeliveryPort = {
  subscribers: (sessionId: string) => readonly Subscriber[]
  send: (subscriber: Subscriber, event: () => AgentSessionSubscribeEvent) => void
  now: () => number
  /** The session gained its first, or lost its last, subscriber that shows suggestions. */
  onInterestChanged: (sessionId: string, wanted: boolean) => void
}

/** Each session's latest suggestion, sent only to subscribers that show suggestions. */
export class AgentSessionPromptSuggestionDelivery {
  private readonly bySession = new Map<string, AgentSessionPromptSuggestion>()
  private readonly wanted = new Set<string>()
  private readonly restored = new Map<string, SavedSuggestion>()

  constructor(private readonly port: PromptSuggestionDeliveryPort) {}

  async restoreAfterUpdate(directory: string): Promise<void> {
    for (const entry of await withTimeout(takeUpdateSuggestions(directory), 250, [])) {
      this.restored.set(entry.sessionId, entry)
    }
  }

  saveForUpdate(
    directory: string,
    readCodexJournal: (id: string) => SuggestionJournal | undefined
  ): Promise<void> {
    // A slow optional handoff must not hold up the installer's shutdown deadline.
    return withTimeout(
      saveUpdateSuggestions(directory, this.bySession, readCodexJournal),
      250,
      undefined
    )
  }

  publish(sessionId: string, suggestion: AgentSessionPromptSuggestion | null): void {
    this.restored.delete(sessionId)
    // A clear always goes out: a reader may hold one this map already evicted.
    if (suggestion && this.bySession.get(sessionId)?.id === suggestion.id) {
      return
    }
    rememberLatestPerSession(this.bySession, sessionId, suggestion)
    for (const subscriber of this.port.subscribers(sessionId)) {
      this.send(subscriber, suggestion)
    }
  }

  /** Restates the retained value after the opening frames; a resumed reader may hold a stale one. */
  opened(subscriber: Subscriber, journal: SuggestionJournal): void {
    const saved = this.restored.get(subscriber.sessionId)
    if (saved && subscriber.showsPromptSuggestions) {
      this.restored.delete(subscriber.sessionId)
      if (journal.identity.agent === 'codex' && saved.position === suggestionPosition(journal)) {
        rememberLatestPerSession(this.bySession, subscriber.sessionId, saved.suggestion)
      }
    }
    const current = this.bySession.get(subscriber.sessionId)
    if (subscriber.showsPromptSuggestions && current) {
      // Keep a reopened chat near the front of the bounded update handoff.
      rememberLatestPerSession(this.bySession, subscriber.sessionId, current)
    }
    this.send(subscriber, current ?? null)
    this.reconcile(subscriber.sessionId)
  }

  /** Recounted from the live set, so a subscriber replaced under the same id cannot leave it stale. */
  reconcile(sessionId: string): void {
    const wanted = this.port
      .subscribers(sessionId)
      .some((subscriber) => subscriber.showsPromptSuggestions)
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
    const hostNow = this.port.now()
    this.port.send(subscriber, () => ({
      type: 'batch',
      sessionId: subscriber.sessionId,
      batch: emptyAgentSessionBatch(subscriber.cursor),
      fence: subscriber.fence,
      hostNow,
      promptSuggestion: suggestion
    }))
  }
}
