import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { SlackMirrorTurn } from './slack-mirror'
import { setPromptPublication } from './external-conversation-prompt-publication'
import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type {
  ConnectorActsFor,
  ConnectorEvent,
  ConnectorFailure,
  ConnectorPrompt,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { liveLinkAgent, type ChatNews } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import {
  allLinks,
  findLinkForPane,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import { AnsweredPrompts, type PendingPromptsRead } from './external-conversation-answered-prompts'
import { ShownPrompts, type SnapshotEntryTrace } from './external-conversation-snapshot-prompts'
import type { StructuredAgentSessionPromptStanding } from '../native-chat/agent-session-wire/observations/structured-agent-session-prompt-standing'
import type { ConversationWorkersDeps, WorkersSnapshot } from './external-conversation-workers'
import { ConversationTurnActivity, type ActivityEvent } from './external-conversation-turn-activity'
import {
  conversationPane,
  replyTargetOf,
  type ConversationPane,
  type ReplyTarget
} from './external-conversation-types'

export type ConversationEvent =
  // actsFor: whom the linked chat acts for, once Orca recorded it.
  | (ConversationPane & {
      kind: 'linked'
      agent: ExternalConversationLink['agent']
      actsFor?: ConnectorActsFor
    })
  // The linked chat was deleted, so its thread is free.
  | (ConversationPane & { kind: 'unlinked' })
  // answered: the agent worked past this prompt, so someone answered it in Orca.
  | (ConversationPane & {
      kind: 'prompt'
      prompt: ConnectorPrompt
      answered?: true
      answeredWith?: string
    })
  // deliveryId: the delivery the turn answers, when exactly one started it.
  // adopted: of a turn its conversation didn't ask for, shown for its prompt.
  | (ConversationPane & { kind: 'turn-started'; at: number; deliveryId?: string; adopted?: true })
  | (ConversationPane & {
      kind: 'turn-ended'
      /** The ended turn's turn-started `at`; null when its start predates this watch. The cloud ends
       *  its open turn when that is no newer, so a restart's end can name this start as a fence. */
      turnId: number | null
      /** Host verdict; null means none was recorded. */
      stopReason: AgentTurnOutcome | null
      lastAssistantMessage?: string
      at: number
      /** Whether a connector delivery or someone in Orca asked for the turn. */
      origin?: ConnectorTurnOrigin
      /** Why a failed turn failed. */
      failure?: ConnectorFailure
      /** Pull requests the conversation's bot work opened. */
      links?: ConnectorWorkLink[]
      /** An Orca-typed turn whose owner's words posted to the Slack thread: its reply posts too. */
      mirror?: true
      /** The thread's turn state only: its answer goes through the reply outbox. */
      stateOnly?: true
      /** Paused at a usage limit with a known reset: an automatic continue picks it up then. */
      resumes?: true
      /** Of a turn its conversation didn't ask for, shown for its prompt. */
      adopted?: true
    } & Pick<Extract<ConnectorEvent, { kind: 'turn-ended' }>, 'turnFor' | 'answerDeliveryId'>)
  // Whether orchestration workers or Claude background tasks the chat started still run, told on each change.
  | (ConversationPane &
      NonNullable<WorkersSnapshot['workers']> & { kind: 'workers'; running: boolean })
  // What a heard turn is doing now (the tool it is inside), a few seconds apart at most.
  | ActivityEvent

export type ConversationSnapshot = {
  kind: 'snapshot'
  conversations: (ConversationPane & {
    agent: ExternalConversationLink['agent']
    working: boolean
    prompt: ConnectorPrompt | null
    /** The pane's latest turn, as its turn events name it; null before any. */
    turnId: number | null
    /** When the conversation last showed activity: its link, or its agent's latest status report. */
    activeAt: number
    /** Why the entry reads as it does, for the snapshot's trace and for a watch that must not see a
     *  turn heard only for its prompt (`heard: 'none'`); never sent. */
    trace?: SnapshotEntryTrace
  } & WorkersSnapshot)[]
}

export type ConversationWatchListener = (event: ConversationSnapshot | ConversationEvent) => void

export type ConversationEventsDeps = {
  store: ExternalConversationLinkStore
  /** Live provider of a linked session; absent falls back to `link.agent`. */
  agentOf?: (sessionId: string) => string | undefined
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => () => void
  pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
  /** The chat's pending prompts, `pendingPrompt`'s first. */
  pendingPrompts: PendingPromptsRead
  /** A shown prompt's standing in the chat's journal; `unknown` when the chat can't tell now. */
  promptStanding: (
    link: ExternalConversationLink,
    promptId: string,
    cursor?: AgentJournalCursor
  ) => StructuredAgentSessionPromptStanding
  promptCursor?: (link: ExternalConversationLink, id: string) => AgentJournalCursor | undefined
  /** Native chats' prompts and turn ends; returns the release. */
  onChatNews: (listener: (news: ChatNews) => void) => () => void
  onWatchDisposed?: () => void
  /** Read once per ended chat turn. */
  chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin
  /** Whether a delivery was sent to the chat (or its running turn claims some) and it hasn't ended. */
  chatTurnDelivered: (sessionId: string) => boolean
  /** The delivery a chat turn that began at `turnAt` answers; taken once. */
  chatTurnDelivery: (sessionId: string, turnAt: number) => string | undefined
  /** Whether a delivery the chat took waits for a turn to name it. */
  chatTurnWaiting: (sessionId: string) => boolean
  /** Whether reports from workers its conversation's turns started opened the chat's running turn. */
  runningTurnReported: (sessionId: string) => boolean
  /** The pull requests a bot conversation's work opened, read once per ended turn. */
  workLinks: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
  workerActivities: ConversationWorkersDeps['workerActivities']
  /** Whether the cloud routes a bot's prompts by who raised them (prompts.audience). */
  promptsAudience: () => boolean
  /** The ended turn's owner posts to its Slack thread, taken once; null when none posted. */
  mirrorTurn?: (sessionId: string) => SlackMirrorTurn | null
  /** Whom a chat's conversation acts for, as Orca recorded it. */
  actsForOf?: (sessionId: string) => ConnectorActsFor | undefined
  replyFill?: () => ConversationReplyFill | null
  enqueueLocalTurnReply?: (event: Extract<ConversationEvent, { kind: 'turn-ended' }>) => boolean
  /** The message that opened the chat's running turn; null when none runs. */
  turnOpener: (sessionId: string) => AgentJournalRenderItem | null
  turnPlan?: ConstructorParameters<typeof ConversationTurnActivity>[0]['turnPlan']
  turnStartedAt?: (sessionId: string) => number | null
  resolvedPrompt?: (
    sessionId: string,
    itemId: string
  ) => AgentJournalRenderItem | null | Promise<AgentJournalRenderItem | null>
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
}

/** Linked chats' events: turn starts from their status rows, prompts and ends from their host's feed. */
export class ConversationEvents {
  private readonly listeners = new Set<ConversationWatchListener>()
  private readonly chats: ChatTurns
  private readonly answered: AnsweredPrompts
  // What each told turn is doing, from its status row's tool.
  private readonly activity: ConversationTurnActivity
  // Outlives a watch, so a reconnect never withdraws a prompt the chat still holds.
  private readonly shown = new ShownPrompts()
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
        this.shown.forgetPane(paneKey)
        this.activity.forget(paneKey)
      }
    })
  }

  watch(listener: ConversationWatchListener): () => void {
    if (!this.release) {
      const unsubscribe = this.deps.onAgentPaneChange((change) => {
        // The turn's start first, then what that turn is doing.
        ;[this.chats, this.activity].forEach((watcher) => watcher.observe(change.paneKey))
        this.answered.settle(change.paneKey)
      })
      const releaseChats = this.deps.onChatNews((news) => this.answered.tell(news))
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
    this.chats.dates.forget(link.paneKey)
    this.activity.forget(link.paneKey)
    this.emit({ kind: 'unlinked', ...conversationPane(link, workspace.worktreeId) })
  }

  /** A delivery an already linked chat took. */
  delivered(link: ExternalConversationLink): void {
    this.chats.delivered(link.paneKey, link.sessionId)
  }

  /** Before a connector answers a prompt; call the result if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const { generation } = this.shown
    const restoreAnswered = this.answered.answering(paneKey, promptId)
    const restoreShown = this.shown.take(paneKey, promptId)
    // An answer that lands after an account reset restores nothing of the old account.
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
    this.deps.onWatchDisposed?.()
  }

  /** Signed out or another account: nothing the last one was told carries over. */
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
          activeAt: Math.max(link.createdAt, row?.receivedAt ?? 0),
          ...this.chats.workers.snapshotOf(link.paneKey),
          trace: {
            sessionId: link.sessionId,
            promptId: live?.promptId ?? restated?.promptId ?? null,
            heard: this.chats.heardBy(link),
            prompt: live ? 'live' : restated?.prompt ? 'restated' : 'none',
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
    setPromptPublication(target, this.shown.offer(link, promptId, cursor))
  }

  private emit(event: ConversationEvent): void {
    this.answered.saw(event)
    if (event.kind === 'prompt') {
      if (event.answered) {
        this.shown.forgetPrompt(event.paneKey, event.prompt.promptId)
      } else {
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
  }
}
