import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { chatPaneKey, liveLinkAgent, type ChatNews } from './external-conversation-chat'
import { PromptTurns } from './external-conversation-prompt-turns'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane } from './external-conversation-types'
import { settleReadTurnEnd } from './external-conversation-origin-turn-end'
import { emitEndedTurn } from './local-turn-reply-queue'
import { turnLeave } from './external-conversation-thread-leaves'
import { ToldWorkLinks } from './external-conversation-told-work-links'
import { ConversationWorkers } from './external-conversation-workers'
import { opensRequest } from './external-conversation-turn-opener'
import { TurnDates } from './external-conversation-turn-dates'
import type { ChatTurnsDeps } from './external-conversation-chat-turns-deps'
import {
  endAdoptedTurn,
  endMirroredTurn,
  readOnce,
  type ChatTurnEnd
} from './external-conversation-turn-ends'

import {
  chatTurnFor,
  conversationOwnsTurn,
  leadOf,
  TurnEndSettler
} from './external-conversation-turn-state'

/**
 * Chats' turn events: starts from the lead's state on the status row; prompts and ends from the host's
 * feed. A turn's end follows its workers' state, so it never reads done while they run.
 */
export class ChatTurns {
  private generation = 0
  // A chat turn's id is the start this told; the host's feed names none.
  private readonly startedAt = new Map<string, number>()
  private readonly settling = new TurnEndSettler()
  private readonly leadState = new Map<string, AgentStatusState>()
  // The dates each chat's open (or last ended) turn showed on its status row: the turn's identity.
  readonly dates = new TurnDates()
  // Chats whose current turn the conversation was told of; false for one it only `asked` for, whose
  // end posts no words of its own.
  private readonly told = new Map<string, boolean>()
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
      remember: this.remember
    })
  }

  private readonly remember = (paneKey: string, at: number): void => {
    this.startedAt.set(paneKey, at)
    this.dates.tookOver(paneKey, at, this.openerOf(paneKey))
    const row = this.deps.readHookRow(paneKey)
    void (row && this.leadState.set(paneKey, leadOf(row).state))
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

  /** Whether a turn is running or still asynchronously settling its end on `paneKey`. */
  readonly turnBusy = (paneKey: string): boolean =>
    this.turnOf(paneKey) !== null || this.settling.has(paneKey)

  private readonly notifySettled = (...links: (ExternalConversationLink | undefined)[]): void =>
    new Set(links.flatMap((l) => (l ? [l.externalId] : []))).forEach((id) =>
      this.deps.turnEndSettled?.(id)
    )

  /** Whether the conversation hears of the chat's current turn: its start, prompts, end, snapshot. */
  readonly hears = (link: ExternalConversationLink): boolean =>
    this.prompts.adoptedTurn(link)
      ? this.deps.promptsAudience()
      : this.told.has(link.paneKey) || this.owns(link) || this.asked(link)

  readonly shownPrompt = (linked: LinkedConversation, tellStart: boolean): ConnectorPrompt | null =>
    this.prompts.shownPrompt(linked, tellStart)

  /** Why `hears` holds, for a snapshot's trace. */
  heardBy(link: ExternalConversationLink): 'told' | 'delivery' | 'report' | 'none' {
    const delivered = this.deps.chatTurnDelivered(link.sessionId) || this.asked(link)
    const heard = delivered ? 'delivery' : this.owns(link) ? 'report' : 'none'
    return this.told.has(link.paneKey) ? 'told' : heard
  }

  private owns(link: ExternalConversationLink): boolean {
    return conversationOwnsTurn(link, {
      delivered: this.deps.chatTurnDelivered,
      reported: this.deps.runningTurnReported
    })
  }

  /** By the journal: a delivery's mark is gone after a restart, and after the turn before ends. */
  private readonly asked = (link: ExternalConversationLink): boolean =>
    opensRequest(link, this.deps.turnOpener(link.sessionId))

  /** Whether the chat only runs a `/compact`: its end is never told, so it is no turn here. */
  private runsCommand(paneKey: string): boolean {
    const sessionId = this.deps.linkedFor(paneKey)?.link.sessionId
    return sessionId !== undefined && this.deps.runsCommand?.(sessionId) === true
  }

  /** A watch's snapshot tells of a turn begun before it, which is that turn from then on. */
  adopt(paneKey: string): number | null {
    const at = this.runsCommand(paneKey) ? null : this.turnOf(paneKey)
    if (at !== null) {
      this.remember(paneKey, at)
      // A turn adopted for its prompt stays adopted: its end tells no words.
      if (!this.prompts.adopted.has(paneKey)) {
        const link = this.deps.linkedFor(paneKey)?.link
        this.told.set(paneKey, !link || this.owns(link))
      }
    }
    return at
  }

  private tell(
    paneKey: string,
    linked: { link: ExternalConversationLink; workspace: { worktreeId: string } },
    at: number
  ): boolean {
    if (!this.owns(linked.link) && !this.asked(linked.link)) {
      return false
    }
    if (this.prompts.adopted.has(paneKey)) {
      return true
    }
    this.told.set(paneKey, this.owns(linked.link))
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
  readonly toldTurn = (paneKey: string): number | null =>
    this.told.has(paneKey) ? (this.startedAt.get(paneKey) ?? null) : null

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
      void (this.workers.hasTasks(paneKey) && this.workers.check(paneKey, 'tasks'))
      void (previous === 'working' && !this.turnBusy(paneKey) && this.notifySettled(linked.link))
      return
    }
    if (this.runsCommand(paneKey)) {
      return
    }
    if (
      // Resumed from an answered prompt: the same turn.
      (open !== undefined && (previous === 'blocked' || previous === 'waiting')) ||
      open === lead.stateStartedAt ||
      // Still working with no delivery waiting to start another, a new date is the row re-dating its
      // turn (from the send to its handover), not a new turn.
      (open !== undefined &&
        previous === 'working' &&
        !this.deps.chatTurnWaiting(linked.link.sessionId))
    ) {
      if (open !== undefined) {
        this.dates.showed(paneKey, lead.stateStartedAt, this.openerOf(paneKey) ?? null)
        // Its opener can come after the row reads working.
        void (this.asked(linked.link) && this.delivered(paneKey, linked.link.sessionId))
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
    if (this.runsCommand(paneKey)) {
      return
    }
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
      const linked = this.deps.linkedFor(paneKey)
      // Closed mid-turn, the turn ends with no completion: its delivery owns no later turn.
      this.deps.chatTurnOrigin(news.sessionId, this.startedAt.get(paneKey) ?? null)
      this.startedAt.delete(paneKey)
      this.told.delete(paneKey)
      this.dates.forget(paneKey)
      this.notifySettled(linked?.link)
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
      // Its start is told first, so its end names a turn even when no working row comes between.
      const open = !this.told.has(paneKey) && this.asked(linked.link) && this.adopt(paneKey)
      void (typeof open === 'number' && this.tell(paneKey, linked, open))
      const prompt = this.shownPrompt(linked, true)
      void (prompt && this.deps.emit({ kind: 'prompt', ...at, prompt }))
      return
    }
    // Read with the end's turn id in one tick so both name one turn; its message is read later.
    const origin = this.deps.chatTurnOrigin(news.sessionId, this.turnOf(paneKey))
    const ended = {
      kind: 'turn-ended' as const,
      ...at,
      turnId: this.turnOf(paneKey),
      stopReason: news.outcome,
      at: news.at
    }
    const live = () => generation === this.generation
    const settle = this.settling.begin(
      paneKey,
      () => live() && this.notifySettled(linked.link, this.deps.linkedFor(paneKey)?.link)
    )
    try {
      this.startedAt.delete(paneKey)
      this.dates.endedTurn(paneKey)
      const heard = this.told.get(paneKey) === true || origin === 'delivery'
      const told = this.told.delete(paneKey)
      const adopted = this.prompts.adopted.delete(paneKey)
      const persistedAdopted = linked.link.adoptedTurn
      const deferClear =
        persistedAdopted &&
        !heard &&
        !mirrored &&
        linked.link.source === 'slack' &&
        news.outcome === 'failure'
      if (persistedAdopted && !deferClear) {
        this.deps.keepAdoptedTurn(linked, undefined)
      }
      const end: ChatTurnEnd = {
        ended,
        slackNotice: this.deps.slackNotice,
        localAudience: () => {
          if (linked.link.source !== 'slack') {
            return true
          }
          const current = this.deps.linkedFor(paneKey)?.link
          return (
            current?.externalId === linked.link.externalId &&
            current.sessionId === news.sessionId &&
            current.source === linked.link.source &&
            current.account === linked.link.account &&
            !current.muted &&
            !current.mirrorBlocked &&
            current.bot?.botId === linked.link.bot?.botId
          )
        },
        clearAdoption: deferClear
          ? () => {
              const current = this.deps.linkedFor(paneKey)
              if (
                current?.link.adoptedTurn?.itemId === persistedAdopted.itemId &&
                current.link.sessionId === news.sessionId &&
                current.link.externalId === linked.link.externalId
              ) {
                this.deps.keepAdoptedTurn(current, undefined)
              }
            }
          : undefined,
        news,
        agent: liveLinkAgent(this.deps.agentOf, linked.link),
        emit: this.deps.emit,
        turnFor: chatTurnFor(origin, this.deps.actsForOf?.(news.sessionId)),
        workersChecked: () => this.workers.check(paneKey, 'turn-ended'),
        current: live,
        leave: turnLeave(linked.link, ended.turnId, this.deps.leaveLines, live)
      }
      // Capture confirmed shown async question ids before readTurn() so a new turn cannot clear them.
      const shownAsyncIds = this.deps.shownAsyncPromptIds?.(paneKey)
      // A synced Orca-typed turn the thread didn't hear posts its reply too.
      if (mirrored && !heard) {
        return settle.track(endMirroredTurn(end, mirrored, linked.link, shownAsyncIds))
      }
      // Someone in the thread spoke during it: the thread mirrors the chat, so it gets the answer
      // whatever opened the turn.
      if (adopted && !heard) {
        end.leave.settle()
        return settle.track(endAdoptedTurn(end, this.deps.promptsAudience))
      }
      // A turn begun in Orca never reached the conversation, so its end doesn't either.
      if (shared && !told && !heard && !persistedAdopted) {
        end.leave.settle()
        return settle.finish()
      }
      settle.track(
        settleReadTurnEnd({
          end,
          linked,
          origin,
          paneKey,
          heard,
          persistedAdopted,
          mirrored,
          shownAsyncIds,
          links: readOnce(() => this.toldLinks.next(paneKey, linked.link)),
          emitEndedTurn,
          deps: this.deps
        })
      )
    } catch (error) {
      settle.finish()
      throw error
    }
  }

  /** The seam is gone: a turn end still being read reaches no one. */
  reset(): void {
    this.generation += 1
    this.dates.clear()
    this.settling.clear()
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
