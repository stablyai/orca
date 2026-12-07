import type { AgentStatusState } from '../../shared/agent-status/contracts/agent-status-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { chatPaneKey, type ChatNews } from './external-conversation-chat'
import { PromptTurns } from './external-conversation-prompt-turns'
import { DeferredStarts } from './external-conversation-deferred-starts'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane } from './external-conversation-types'
import { opensConversationReport, reportClaimMatches } from './external-conversation-turn-opener'
import { turnLeave } from './external-conversation-thread-leaves'
import { ToldWorkLinks } from './external-conversation-told-work-links'
import { ConversationWorkers } from './external-conversation-workers'
import { TurnDates } from './external-conversation-turn-dates'
import type { ChatTurnsDeps } from './external-conversation-chat-turns-deps'
import * as turnEnds from './external-conversation-turn-ends'

import * as turnState from './external-conversation-turn-state'
export { conversationOwnsTurn, leadOf } from './external-conversation-turn-state'
export { conversationWorking } from './external-conversation-turn-state'

/**
 * Chats' turn events: starts from the lead's state on the status row; prompts and ends from the host's
 * feed. A turn's end follows its workers' state, so it never reads done while they run.
 */
export class ChatTurns {
  private generation = 0
  readonly deferred: DeferredStarts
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
    // A held start is told only for the link it was held for, and while its turn is the pane's.
    this.deferred = new DeferredStarts(
      deps,
      (pane, linked, at) =>
        turnState.sameLink(deps.linkedFor(pane)?.link, linked.link) &&
        this.tell(pane, linked, at, 'held'),
      (pane) => ({
        at: this.startedAt.get(pane),
        working: this.leadState.get(pane) === 'working'
      })
    )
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
          this.leadState.set(paneKey, turnState.leadOf(row).state)
        }
      }
    })
  }

  /** The turn a chat is in: the one told, else (a watch begun mid-turn) its working lead's start. */
  turnOf(paneKey: string): number | null {
    return this.startedAt.get(paneKey) ?? turnState.chatTurnFromRow(this.deps, this.dates, paneKey)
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
    return turnState.chatTurnHeardBy(
      this.told.has(link.paneKey),
      () => this.owns(link),
      () => this.deps.chatTurnDelivered(link.sessionId)
    )
  }

  private owns(link: ExternalConversationLink): boolean {
    return turnState.conversationOwnsTurn(link, {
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
    at: number,
    // held: told from a held start; keyed: a start the delivery's own send may open.
    mode?: 'held' | 'keyed'
  ): boolean {
    if (!this.owns(linked.link)) {
      return false
    }
    if (this.prompts.adopted.has(paneKey)) {
      return true
    }
    if (mode !== 'held' && this.deferred.hold(paneKey, linked, at, mode === 'keyed')) {
      return false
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
  private openerOf = (paneKey: string) => turnState.chatTurnOpenerOf(this.deps, paneKey)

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
    this.deferred.flush(paneKey)
    const lead = turnState.leadOf(row)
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
        this.deps.chatTurnSends(linked.link.sessionId).length === 0)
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
    this.tell(paneKey, linked, lead.stateStartedAt, 'keyed')
  }

  /** A chat linked mid-turn (a bot's shared Chat) joins that turn and its open prompt. */
  joined(paneKey: string, sessionId: string): void {
    const row = this.deps.readHookRow(paneKey)
    const linked = row?.structuredHost ? this.deps.linkedFor(paneKey) : null
    const lead = row ? turnState.leadOf(row) : null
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
    this.deferred.ended(paneKey, news)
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
    const shared = linked.link.bot?.kind === 'bot-chat'
    if (news.kind === 'prompt') {
      const prompt = this.shownPrompt(linked, true)
      if (prompt) {
        this.deps.emit({ kind: 'prompt', ...at, prompt })
      }
      return
    }
    // Read with the end's turn id in one tick so both name one turn; its message is read later.
    const origin = turnState.chatTurnEndOrigin(this.deps, news, this.turnOf(paneKey))
    const ended = {
      kind: 'turn-ended' as const,
      ...at,
      turnId: this.turnOf(paneKey),
      stopReason: news.outcome,
      at: news.at
    }
    this.startedAt.delete(paneKey)
    this.dates.endedTurn(paneKey)
    const heard = this.told.delete(paneKey) || origin === 'delivery'
    const adopted = this.prompts.adopted.delete(paneKey)
    const persistedAdopted = linked.link.adoptedTurn
    if (persistedAdopted) {
      this.deps.keepAdoptedTurn(linked, undefined)
    }
    const live = () => generation === this.generation
    const end: turnEnds.ChatTurnEnd = {
      ended,
      news,
      agent: linked.link.agent,
      emit: this.deps.emit,
      turnFor: turnState.chatTurnFor(origin, this.deps.actsForOf?.(news.sessionId)),
      workersChecked: () => this.workers.check(paneKey, 'turn-ended'),
      current: live,
      leave: turnLeave(linked.link, ended.turnId, this.deps.leaveLines, live)
    }
    // A synced Orca-typed turn the thread didn't hear posts its reply too.
    if (mirrored && !heard) {
      return turnEnds.endMirroredTurn(end, mirrored, linked.link)
    }
    // Someone in the thread spoke during it: the thread mirrors the chat, so it gets the answer
    // whatever opened the turn.
    if (adopted && !heard) {
      end.leave.settle()
      return turnEnds.endAdoptedTurn(end, this.deps.promptsAudience)
    }
    // A turn begun in Orca never reached the conversation, so its end doesn't either.
    if (shared && !heard && !persistedAdopted) {
      return end.leave.settle()
    }
    void news.readTurn().then(async (turn) => {
      const links = turnEnds.readOnce(() => this.toldLinks.next(paneKey, linked.link))
      // Mail finishing what its conversation asked (its workers' reports, another bot's answer to its
      // request) woke the chat, so the answer goes back there; other mail is answered in Orca.
      // A send the pause refused ran no turn: no opener of its answers the thread as a report turn.
      const opener = news.pausedBeforeAgent ? null : (turn.opener ?? turn.latestOpener)
      const reported =
        origin === 'local' && !shared && opensConversationReport(opener?.body, linked.link)
      const fill = this.deps.replyFill?.()
      const liveLink = () => this.deps.linkedFor(paneKey)?.link
      const reportLink = reported ? liveLink : undefined
      const replied = await turnEnds.endRepliedTurn(end, turn, linked.link, links, fill, reportLink)
      if (replied === 'told') {
        return
      }
      const reply = turnEnds.turnReply(linked.link, turn)
      const words = turnEnds.legacyTurnWords(turn, linked.link, replied, reply)
      if (!heard && !reported) {
        // Only a turn adopted for a prompt before a restart or watch gap ends here.
        if (persistedAdopted && turn.opener?.itemId === persistedAdopted.itemId) {
          ended.turnId = persistedAdopted.at
          turnEnds.endAdoptedTurn(end, this.deps.promptsAudience, turn)
        }
        return end.leave.settle()
      }
      const [workLinks] = await Promise.all([links(), this.workers.check(paneKey, 'turn-ended')])
      // Check both captured destination and live link synchronously right before emitting.
      if (!live() || !reportClaimMatches(opener, linked.link, liveLink())) {
        return live() ? end.leave.settle() : undefined
      }
      // Owner words steered in and posted to the thread go before the answer.
      ;(mirrored ? mirrored.release : this.deps.emit)({
        ...ended,
        ...end.turnFor(turn),
        origin: reported ? 'delivery' : origin,
        ...(words ? { lastAssistantMessage: words } : {}),
        ...turnEnds.turnFailure(end, turn),
        ...(workLinks.length > 0 ? { links: workLinks } : {})
      })
      end.leave.settle(mirrored ? 'held' : 'end')
    })
  }

  /** Signed out or another account: a turn end still being read reaches no one. */
  reset(): void {
    this.generation += 1
    this.deferred.clear()
    this.dates.clear()
    this.clear()
  }

  /** A watch went; a turn end still being read reaches the next one. Ended turns' dates are kept,
   *  so the next watch's snapshot doesn't take one's row for a running turn. */
  clear(): void {
    this.dates.gap()
    this.deferred.clear()
    this.startedAt.clear()
    this.told.clear()
    this.prompts.clear()
    this.toldLinks.clear()
    this.leadState.clear()
    this.workers.clear()
  }
}
