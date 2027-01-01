import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { setPromptPublication } from './external-conversation-prompt-publication'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ConnectorActsFor } from '#shared/connectors/connector-cloud-contract'
import { isAsyncQuestionPrompt } from './external-conversation-async-questions'
import { chatPaneKey, liveLinkAgent } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import { allLinks, findLinkForPane, type LinkedConversation } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import { AnsweredPrompts } from './external-conversation-answered-prompts'
import { ShownPrompts } from './external-conversation-snapshot-prompts'
import { ConversationTurnActivity } from './external-conversation-turn-activity'
import { connectorReplyStampsOf } from '#shared/agent-session/journal/journal-connector-reply-turn'
import { stampedRequests } from './external-conversation-turn-opener'
import { conversationPane, replyTargetOf, type ReplyTarget } from './external-conversation-types'
import type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot,
  ConversationWatchListener
} from './external-conversation-event-types'
export type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot,
  ConversationWatchListener
} from './external-conversation-event-types'

const CARD_WAIT_MS = 3_000

/** Linked chats' events: turn starts from their status rows, prompts and ends from their host's feed. */
export class ConversationEvents {
  private readonly listeners = new Set<ConversationWatchListener>()
  private readonly chats: ChatTurns
  private readonly answered: AnsweredPrompts
  // What each told turn is doing, from its status row's tool.
  private readonly activity: ConversationTurnActivity
  // Outlives a watch, so a reconnect never withdraws a prompt the chat still holds.
  private readonly shown = new ShownPrompts()
  private readonly confirmedAsync = new Map<string, string>()
  // The question sent in this turn.
  private readonly sentAsync = new Map<string, string>()
  private readonly awaitedCards = new Map<string, (promptId: string) => void>()
  private release: (() => void) | null = null

  constructor(private readonly deps: ConversationEventsDeps) {
    this.answered = new AnsweredPrompts({
      ...deps,
      news: (news) => this.chats.news(news),
      emit: (event) => this.emit(event)
    })
    this.activity = new ConversationTurnActivity({
      ...deps,
      emit: (event) => this.emit(event),
      toldTurn: (paneKey) => this.chats.toldTurn(paneKey),
      linkedFor: (paneKey) => this.linkedFor(paneKey)
    })
    this.chats = new ChatTurns({
      ...deps,
      linkedFor: (paneKey) => this.linkedFor(paneKey),
      emit: (event) => this.emit(event),
      keepAdoptedTurn: ({ link, workspace }, adoptedTurn) => {
        try {
          writeLinkFact(deps.store, link, { adoptedTurn }, workspace)
        } catch (error) {
          // Only a restarted watch reads it back; this one keeps the adoption in memory.
          console.warn('[connector] could not keep an adopted turn on its link', error)
        }
      },
      turnEnded: (paneKey) => {
        const sid = this.linkedFor(paneKey)?.link.sessionId
        this.shown.forgetPane(paneKey, sid ? this.deps.openAsyncQuestionId(sid) : null)
        this.activity.forget(paneKey)
      },
      shownAsyncPromptIds: (paneKey) => {
        const id = this.confirmedAsync.get(paneKey)
        const sid = this.linkedFor(paneKey)?.link.sessionId
        const open = sid ? this.deps.openAsyncQuestionId(sid) : null
        if (open && open !== id && this.sentAsync.get(paneKey) === open) {
          return this.cardShown(paneKey, open)
        }
        // Keep delivery confirmation if the question was skipped/closed mid-turn (`!open`), but
        // do not strip an older question superseded by a newer still-open question (`open !== id`).
        return id && (!open || open === id) ? new Set([id]) : new Set()
      }
    })
  }

  watch(listener: ConversationWatchListener): () => void {
    if (!this.release) {
      const unsubscribe = this.deps.onAgentPaneChange((change) => {
        // The turn's start first, then what that turn is doing.
        ;[this.chats, this.activity].forEach((watcher) => watcher.observe(change.paneKey))
        this.answered.settle(change.paneKey)
        if (this.chats.turnBusy(change.paneKey)) {
          this.syncAsync(change.paneKey)
        }
      })
      const releaseChats = this.deps.onChatNews(
        (news) => this.answered.tell(news),
        (sessionId, revision) => this.activity.observe(chatPaneKey(sessionId), revision)
      )
      this.release = () => {
        unsubscribe()
        releaseChats()
      }
    }
    this.listeners.add(listener)
    // Subscribe before reading the snapshot to avoid losing intervening changes.
    const snapshot = this.snapshot()
    // Chats closed or unlinked while nothing watched leave no turn dates behind.
    this.chats.dates.retain(new Set(snapshot.conversations.map(({ paneKey }) => paneKey)))
    this.answered.saw(snapshot)
    listener(snapshot)
    this.chats.workers.watched(snapshot.conversations)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.dispose()
      }
    }
  }

  linked({ workspace, link }: LinkedConversation, actsFor?: ConnectorActsFor): void {
    this.emit({
      kind: 'linked',
      ...conversationPane(link, workspace.worktreeId),
      agent: liveLinkAgent(this.deps.agentOf, link),
      ...(actsFor ? { actsFor } : {})
    })
    this.chats.joined(link.paneKey, link.sessionId)
  }

  /** A link dropped because its chat is gone. */
  unlinked({ workspace, link }: LinkedConversation): void {
    this.shown.forgetConversation(link)
    this.confirmedAsync.delete(link.paneKey)
    this.chats.dates.forget(link.paneKey)
    this.activity.forget(link.paneKey)
    const pane = conversationPane(link, workspace.worktreeId)
    this.emit({ kind: 'unlinked', ...pane, account: link.account })
  }

  /** Records that a connector posted an interactive card for `promptId` in `paneKey`. */
  confirmAsyncShown(paneKey: string, promptId: string): void {
    this.confirmedAsync.set(paneKey, promptId)
    this.awaitedCards.get(paneKey)?.(promptId)
  }

  /** A turn can end before the connector says that its question's card is there: then the reply waits
   *  a moment, or the question would stand in it too. */
  private cardShown(paneKey: string, promptId: string): Promise<ReadonlySet<string>> {
    const shown = new Promise<ReadonlySet<string>>((resolve) => {
      this.awaitedCards.set(paneKey, (id) => id === promptId && resolve(new Set([id])))
    })
    return withTimeout(shown, CARD_WAIT_MS, new Set())
  }

  /** A delivery an already linked chat took. */
  delivered(link: ExternalConversationLink): void {
    this.chats.delivered(link.paneKey, link.sessionId)
  }

  /** Marks a typed connector reply at admission so a closed async card reads "Answered here". */
  noteConversationReply(paneKey: string): () => void {
    return this.answered.noteConversationReply(paneKey)
  }

  /** Before a connector answers a prompt; call the result if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const { generation } = this.shown
    const restoreAnswered = this.answered.answering(paneKey, promptId)
    const restoreShown = this.shown.take(paneKey, promptId)
    // An answer that lands after the seam is gone restores nothing.
    return () => {
      if (generation === this.shown.generation && restoreShown()) {
        restoreAnswered()
      }
    }
  }

  /** The last watch went: what the chat's turns were is read afresh next time; shown prompts stay. */
  dispose(): void {
    this.release?.()
    this.release = null
    this.listeners.clear()
    this.chats.clear()
    this.activity.clear()
    this.answered.clear()
    this.confirmedAsync.clear()
    this.sentAsync.clear()
    this.awaitedCards.clear()
    this.deps.onWatchDisposed?.()
  }

  /** The seam is gone. */
  reset(): void {
    this.dispose()
    this.chats.reset()
    this.shown.reset()
  }

  private snapshot(): ConversationSnapshot {
    return {
      kind: 'snapshot',
      conversations: [...allLinks(this.deps.store)].map((linked) => {
        const { workspace, link } = linked
        const row = this.deps.readHookRow(link.paneKey)
        const live = this.chats.shownPrompt(linked, false)
        const hears = this.chats.hears(link)
        const restated = live
          ? null
          : this.shown.restate(link, (id, cursor) => this.deps.promptStanding(link, id, cursor))
        const prompt = live ?? restated?.prompt ?? null
        const entry: ConversationSnapshot['conversations'][number] = {
          ...conversationPane(link, workspace.worktreeId),
          agent: liveLinkAgent(this.deps.agentOf, link),
          working: hears && this.chats.dates.leadWorking(link.paneKey, row),
          prompt,
          turnId: hears ? this.chats.adopt(link.paneKey) : null,
          ...(hears ? this.answersOf(link) : {}),
          activeAt: Math.max(link.createdAt, row?.receivedAt ?? 0),
          ...this.chats.workers.snapshotOf(link.paneKey),
          trace: {
            sessionId: link.sessionId,
            promptId: live?.promptId ?? restated?.promptId ?? null,
            heard: this.chats.heardBy(link),
            prompt: live ? 'live' : restated?.prompt ? 'restated' : 'none',
            ...(prompt &&
            !isAsyncQuestionPrompt(prompt) &&
            this.deps.willAskAgain?.(link, prompt.promptId)
              ? { waitsForAgent: true as const }
              : {}),
            ...(restated ? { standing: restated.standing } : {})
          }
        }
        if (prompt) {
          this.publishPrompt(entry, link, prompt.promptId, live !== null)
        }
        return entry
      })
    }
  }

  /** Whether a turn is running or settling its end on `paneKey`. */
  turnBusy(paneKey: string): boolean {
    return this.chats.turnBusy(paneKey)
  }

  /** Where this chat's agent replies: its conversation and the turn it is in, as turn events name it. */
  replyTarget(paneKey: string): ReplyTarget | null {
    const linked = this.linkedFor(paneKey)
    const opener = linked && this.deps.turnOpener(linked.link.sessionId)
    return linked && replyTargetOf(linked, this.chats.turnOf(paneKey), opener)
  }

  private linkedFor(paneKey: string): LinkedConversation | null {
    return findLinkForPane(this.deps.store, paneKey)
  }

  /** A turn end told from outside the chats' feed (one the Slack mirror held); false with no watcher. */
  tell(event: Extract<ConversationEvent, { kind: 'turn-ended' }>): boolean {
    if (this.listeners.size === 0) {
      return false
    }
    this.emit(event)
    return true
  }

  private publishPrompt(
    target: Parameters<typeof setPromptPublication>[0],
    link: ExternalConversationLink,
    promptId: string,
    withCursor: boolean
  ): void {
    const cursor = withCursor ? () => this.deps.promptCursor?.(link, promptId) : undefined
    const onDelivered = (delivered: Parameters<typeof isAsyncQuestionPrompt>[0]) => {
      if (
        isAsyncQuestionPrompt(delivered) &&
        this.listeners.size > 0 &&
        this.linkedFor(link.paneKey)?.link.sessionId === link.sessionId
      ) {
        this.confirmAsyncShown(link.paneKey, promptId)
      }
    }
    setPromptPublication(target, this.shown.offer(link, promptId, cursor, onDelivered))
  }

  private syncAsync(paneKey: string, force = false): void {
    const linked = this.linkedFor(paneKey)
    if (!linked) {
      return
    }
    // Never emit a previous turn's open question once a newer turn has opened (e.g. a typed reply
    // after restart while its user message is still pending delivery).
    const turnOpener = this.deps.turnOpener(linked.link.sessionId)
    const askOpener = this.deps.asyncQuestionOpener(linked.link.sessionId)
    if (turnOpener && askOpener && turnOpener.itemId !== askOpener.itemId) {
      return
    }
    const pending = this.deps.pendingPrompt(linked.link)
    const prompt =
      pending && isAsyncQuestionPrompt(pending) ? this.chats.shownPrompt(linked, false) : null
    if (
      prompt &&
      isAsyncQuestionPrompt(prompt) &&
      (force || !this.answered.isShownOrTold(paneKey, prompt.promptId))
    ) {
      this.emit({
        kind: 'prompt',
        ...conversationPane(linked.link, linked.workspace.worktreeId),
        prompt
      })
    }
  }

  /** The requests the chat's running turn answers. */
  private answersOf(link: ExternalConversationLink): Pick<ConversationEvent, 'answers'> {
    const opener = link.source === 'lark' ? this.deps.turnOpener(link.sessionId) : null
    return opener
      ? { answers: stampedRequests(connectorReplyStampsOf(opener, [opener]), link) }
      : {}
  }

  private emit(told: ConversationEvent): void {
    const running = ['turn-started', 'activity', 'prompt'].includes(told.kind)
    const link = running ? this.linkedFor(told.paneKey)?.link : undefined
    const event = link ? { ...told, ...this.answersOf(link) } : told
    this.answered.saw(event)
    if (event.kind === 'turn-started') {
      this.confirmedAsync.delete(event.paneKey)
      this.sentAsync.delete(event.paneKey)
    }
    if (event.kind === 'prompt') {
      if (event.answered || event.closed) {
        this.shown.forgetPrompt(event.paneKey, event.prompt.promptId)
      } else {
        if (isAsyncQuestionPrompt(event.prompt)) {
          this.sentAsync.set(event.paneKey, event.prompt.promptId)
        }
        const linked = this.linkedFor(event.paneKey)
        if (linked) {
          this.publishPrompt(event, linked.link, event.prompt.promptId, true)
        }
      }
    }
    for (const listener of this.listeners) {
      // Isolate listener failures so other watchers still receive the event.
      try {
        listener(event)
      } catch (error) {
        console.error('[connector] watch listener threw', error)
      }
    }
    if (event.kind === 'turn-ended') {
      this.syncAsync(event.paneKey, true)
    }
  }
}
