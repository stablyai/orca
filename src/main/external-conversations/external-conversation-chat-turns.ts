import type { AgentStatusState } from '../../shared/agent-status/contracts/agent-status-types'
import type {
  ConnectorPrompt,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { chatPaneKey, type ChatNews } from './external-conversation-chat'
import { PromptTurns } from './external-conversation-prompt-turns'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane } from './external-conversation-types'
import { ToldWorkLinks } from './external-conversation-told-work-links'
import { ConversationWorkers } from './external-conversation-workers'
import { TurnDates } from './external-conversation-turn-dates'
import type { ChatTurnsDeps, OwedTurnEndSettle } from './external-conversation-chat-turns-deps'
import {
  endChatTurn,
  endUnattributedTurn,
  ownDeliveries,
  type TurnEndFacts
} from './external-conversation-chat-turn-end'

import { conversationOwnsTurn, leadOf } from './external-conversation-turn-state'
export { conversationOwnsTurn, leadOf }
export { conversationWorking } from './external-conversation-turn-state'

/**
 * Chats' turn events: starts from the lead's state on the status row; prompts and ends from the host's
 * feed. A turn's end follows its workers' state, so it never reads done while they run.
 */
export class ChatTurns {
  private generation = 0
  // A chat turn's id is the start this told; the host's feed names none.
  private readonly startedAt = new Map<string, number>()
  private readonly leadState = new Map<string, AgentStatusState>()
  // The dates each chat's open (or last ended) turn showed on its status row: the turn's identity.
  readonly dates = new TurnDates()
  // Chats whose current turn the conversation was told of.
  private readonly told = new Set<string>()
  private readonly toldLinks: ToldWorkLinks
  private readonly prompts: PromptTurns
  readonly workers: ConversationWorkers

  constructor(private readonly deps: ChatTurnsDeps) {
    this.workers = new ConversationWorkers(deps)
    this.toldLinks = new ToldWorkLinks(deps.workLinks)
    this.prompts = new PromptTurns({
      ...deps,
      turnOf: (paneKey) => this.turnOf(paneKey),
      hears: (link) => this.hears(link),
      remember: (paneKey, at) => {
        this.startedAt.set(paneKey, at)
        this.dates.tookOver(paneKey, at, this.openerOf(paneKey))
        const row = deps.readHookRow(paneKey)
        if (row) {
          this.leadState.set(paneKey, leadOf(row).state)
        }
      }
    })
  }

  /** The turn a chat is in: the one told, else (a watch begun mid-turn) its working lead's start. */
  turnOf(paneKey: string): number | null {
    const known = this.startedAt.get(paneKey)
    if (known !== undefined) {
      return known
    }
    const row = this.deps.readHookRow(paneKey)
    const lead = row?.structuredHost ? leadOf(row) : null
    // A row still showing the ended turn's date is that turn, not one running now.
    return lead?.state === 'working' && !this.dates.isEnded(paneKey, lead.stateStartedAt)
      ? lead.stateStartedAt
      : (this.deps.turnStartedAt?.(this.deps.linkedFor(paneKey)?.link.sessionId ?? '') ?? null)
  }

  /** Whether the conversation hears of the chat's current turn: its start, prompts, end, snapshot. */
  hears(link: ExternalConversationLink): boolean {
    return this.prompts.adoptedTurn(link)
      ? this.deps.promptsAudience()
      : this.told.has(link.paneKey) || this.owns(link)
  }

  shownPrompt(linked: LinkedConversation, tellStart: boolean): ConnectorPrompt | null {
    return this.prompts.shownPrompt(linked, tellStart)
  }

  /** Why `hears` holds, for a snapshot's trace. */
  heardBy(link: ExternalConversationLink): 'told' | 'delivery' | 'report' | 'none' {
    if (this.told.has(link.paneKey)) {
      return 'told'
    }
    if (!this.owns(link)) {
      return 'none'
    }
    return this.deps.chatTurnDelivered(link.sessionId) ? 'delivery' : 'report'
  }

  private owns(link: ExternalConversationLink): boolean {
    return conversationOwnsTurn(link, {
      delivered: this.deps.chatTurnDelivered,
      reported: this.deps.runningTurnReported
    })
  }

  /** A watch's snapshot tells of a turn begun before it, which is that turn from then on. */
  adopt(paneKey: string): number | null {
    const at = this.turnOf(paneKey)
    if (at !== null) {
      this.startedAt.set(paneKey, at)
      this.dates.tookOver(paneKey, at, this.openerOf(paneKey))
      this.leadState.set(paneKey, 'working')
      // A turn adopted for its prompt stays adopted: its end tells no words.
      if (!this.prompts.adopted.has(paneKey)) {
        this.told.add(paneKey)
      }
    }
    return at
  }

  private tell(
    paneKey: string,
    linked: { link: ExternalConversationLink; workspace: { worktreeId: string } },
    at: number
  ): boolean {
    if (!this.owns(linked.link)) {
      return false
    }
    if (this.prompts.adopted.has(paneKey)) {
      return true
    }
    this.told.add(paneKey)
    const deliveryId = this.deps.chatTurnDelivery(linked.link.sessionId, at)
    this.deps.emit({
      kind: 'turn-started',
      ...conversationPane(linked.link, linked.workspace.worktreeId),
      at,
      ...(deliveryId ? { deliveryId } : {})
    })
    return true
  }

  /** The message that opened the turn the chat's host runs now, when it can be read. */
  private openerOf(paneKey: string): string | undefined {
    const sessionId = this.deps.linkedFor(paneKey)?.link.sessionId
    return sessionId === undefined ? undefined : this.deps.turnOpener(sessionId)?.itemId
  }

  /** The chat's running turn, once its conversation was told it started; null for any other. */
  toldTurn(paneKey: string): number | null {
    return this.told.has(paneKey) ? (this.startedAt.get(paneKey) ?? null) : null
  }

  /** A turn starts when the lead starts working, except on resuming from an answered prompt. */
  observe(paneKey: string): void {
    const row = this.deps.readHookRow(paneKey)
    const linked = row?.structuredHost ? this.deps.linkedFor(paneKey) : null
    if (!row || !linked) {
      return
    }
    const lead = leadOf(row)
    const previous = this.leadState.get(paneKey)
    this.leadState.set(paneKey, lead.state)
    const open = this.startedAt.get(paneKey)
    if (lead.state !== 'working') {
      return
    }
    if (
      // Resumed from an answered prompt: the same turn.
      previous === 'blocked' ||
      previous === 'waiting' ||
      open === lead.stateStartedAt ||
      // Still working with no delivery waiting to start another, a new date is the row re-dating its
      // turn (from the send to its handover), not a new turn.
      (open !== undefined &&
        previous === 'working' &&
        !this.deps.chatTurnWaiting(linked.link.sessionId))
    ) {
      if (open !== undefined) {
        this.dates.showed(paneKey, lead.stateStartedAt, this.openerOf(paneKey) ?? null)
      }
      return
    }
    // The ended turn's row read again (a real next turn shows a date of its own).
    if (open === undefined && this.dates.isEnded(paneKey, lead.stateStartedAt)) {
      return
    }
    this.startedAt.set(paneKey, lead.stateStartedAt)
    this.dates.started(paneKey, lead.stateStartedAt, this.openerOf(paneKey))
    this.told.delete(paneKey)
    this.prompts.adopted.delete(paneKey)
    this.tell(paneKey, linked, lead.stateStartedAt)
  }

  /** A chat linked mid-turn (a bot's shared Chat) joins that turn and its open prompt. */
  joined(paneKey: string, sessionId: string): void {
    const row = this.deps.readHookRow(paneKey)
    const linked = row?.structuredHost ? this.deps.linkedFor(paneKey) : null
    const lead = row ? leadOf(row) : null
    if (!linked || !lead || lead.state === 'done') {
      return
    }
    this.leadState.set(paneKey, lead.state)
    this.startedAt.set(paneKey, lead.stateStartedAt)
    this.dates.started(paneKey, lead.stateStartedAt, this.openerOf(paneKey) ?? null)
    this.tell(paneKey, linked, lead.stateStartedAt)
    this.news({ kind: 'prompt', sessionId })
  }

  /** A delivery an already linked chat took joins the turn begun in Orca it runs, which is the
   *  conversation's from then. An ended turn is never told again. */
  delivered(paneKey: string, sessionId: string): void {
    const at = this.startedAt.get(paneKey)
    const linked = this.deps.linkedFor(paneKey)
    if (at !== undefined && linked && !this.told.has(paneKey) && this.tell(paneKey, linked, at)) {
      this.news({ kind: 'prompt', sessionId })
    }
  }

  news(news: ChatNews): void {
    const generation = this.generation
    const paneKey = chatPaneKey(news.sessionId)
    if (news.kind === 'closed') {
      // Closed mid-turn, the turn ends with no completion: its delivery owns no later turn.
      this.deps.chatTurnOrigin(news.sessionId, this.startedAt.get(paneKey) ?? null)
      this.startedAt.delete(paneKey)
      this.told.delete(paneKey)
      this.dates.forget(paneKey)
      return
    }
    if (news.kind !== 'prompt') {
      this.deps.turnEnded?.(paneKey)
      this.workers.turnEnding(paneKey)
    }
    const linked = this.deps.linkedFor(paneKey)
    const mirrored = news.kind === 'turn-ended' ? this.deps.mirrorTurn?.(news.sessionId) : null
    if (!linked) {
      // Unlinked mid-turn, its end still closes the turn, so a relinked chat's next turn names its delivery.
      if (news.kind !== 'prompt') {
        this.deps.chatTurnOrigin(news.sessionId, this.startedAt.get(paneKey) ?? null)
        this.startedAt.delete(paneKey)
        this.dates.forget(paneKey)
      }
      return
    }
    const at = conversationPane(linked.link, linked.workspace.worktreeId)
    if (news.kind === 'prompt') {
      const prompt = this.shownPrompt(linked, true)
      if (prompt) {
        this.deps.emit({ kind: 'prompt', ...at, prompt })
      }
      return
    }
    // Read with the end's turn id in one tick so both name one turn; its message is read later.
    const turnId = this.turnOf(paneKey)
    // An owed end holds the chat's marks from this tick, so the owed send's turn can't read them;
    // an end after one still reading its rows reads its own origin once that one has settled.
    const settling = news.owedSendBehind ? undefined : this.deps.chatTurnSettling(news.sessionId)
    const read:
      | { settle: OwedTurnEndSettle }
      | { origin: ConnectorTurnOrigin }
      | { after: Promise<void> } = news.owedSendBehind
      ? { settle: this.deps.chatTurnOwedEnd(news.sessionId, turnId) }
      : settling
        ? { after: settling }
        : { origin: this.deps.chatTurnOrigin(news.sessionId, turnId) }
    const ended = {
      kind: 'turn-ended' as const,
      ...at,
      turnId,
      stopReason: news.outcome,
      at: news.at
    }
    this.startedAt.delete(paneKey)
    this.dates.endedTurn(paneKey)
    const told = this.told.delete(paneKey)
    const adopted = this.prompts.adopted.delete(paneKey)
    if (linked.link.adoptedTurn) {
      this.deps.keepAdoptedTurn(linked, undefined)
    }
    const live = () => generation === this.generation
    const turnEnd = { paneKey, linked, ended, adopted, mirrored, live }
    if ('origin' in read) {
      return this.endTurn(news, turnEnd, read.origin, told || read.origin === 'delivery')
    }
    if ('after' in read) {
      void read.after.then(() => {
        const origin = this.deps.chatTurnOrigin(news.sessionId, turnId)
        if (live()) {
          this.endTurn(news, turnEnd, origin, told || origin === 'delivery')
        }
      })
      return
    }
    // A send owed behind this end opens a turn of its own, and the chat's delivery marks (or a
    // telling of this turn when that send was taken) may be that send's: whom this end answers is
    // read from its own rows, and it is the conversation's only when they answered it. Read once;
    // a refused read is an unreadable turn, for this end and all it reads after.
    const turnRead = news.readTurn().catch((): EndedChatTurn => ({}))
    void turnRead.then((turn) => {
      // Reset meanwhile (signed out, another account): it takes and gives back nothing.
      const own = live() ? ownDeliveries(turn, linked.link) : null
      const { origin, returned } = read.settle(own)
      if (!live()) {
        return
      }
      if (!own) {
        return endUnattributedTurn(this.deps, turnEnd)
      }
      this.endTurn({ ...news, readTurn: () => turnRead }, turnEnd, origin, origin === 'delivery')
      // The owed send's delivery, given back: the turn it opened is the conversation's.
      if (returned) {
        this.delivered(paneKey, news.sessionId)
      }
    })
  }

  private endTurn(
    news: Extract<ChatNews, { kind: 'turn-ended' }>,
    turnEnd: TurnEndFacts,
    origin: ConnectorTurnOrigin,
    heard: boolean
  ): void {
    const { deps, workers, toldLinks } = this
    endChatTurn({ deps, workers, toldLinks }, news, turnEnd, origin, heard)
  }

  /** Signed out or another account: a turn end still being read reaches no one. */
  reset(): void {
    this.generation += 1
    this.dates.clear()
    this.clear()
  }

  /** A watch went; a turn end still being read reaches the next one. Ended turns' dates are kept,
   *  so the next watch's snapshot doesn't take one's row for a running turn. */
  clear(): void {
    this.dates.gap()
    this.startedAt.clear()
    this.told.clear()
    this.prompts.clear()
    this.toldLinks.clear()
    this.leadState.clear()
    this.workers.clear()
  }
}
