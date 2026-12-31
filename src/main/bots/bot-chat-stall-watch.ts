// A bot chat's turn that went silent: no stream event for the limit, no tool running, nobody asked.
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  hostJournal,
  type ChatModelWaitJournal
} from '../runtime/orchestration/workers/turn-stops/chat-model-wait-journal'
import { WORKER_MODEL_WAIT_MS } from '../runtime/orchestration/workers/turn-stops/worker-model-wait-report'

/** Same as a worker's model-wait limit. */
export const BOT_CHAT_STALL_MS = WORKER_MODEL_WAIT_MS

export type HungBotTurn = { turnItemId: string; turnId: string }

type Watch = {
  turn?: HungBotTurn
  activityAt: number
  /** Running tool calls, in any scope: a long one is work, never a hang. */
  tools: Set<string>
  /** Approvals and questions waiting on a person. */
  prompts: Set<string>
  attention: boolean
  seeding: boolean
  fired?: string
  cancelTimer?: () => void
  unsubscribe: () => void
}

type Timer = (run: () => void, delayMs: number) => () => void

const unrefTimer: Timer = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class BotChatStallWatch {
  private readonly watches = new Map<string, Watch>()

  constructor(
    private readonly deps: {
      /** A bot chat with an agent to move to; no other chat is watched. */
      watches: (sessionId: string) => boolean
      hung: (sessionId: string, turn: HungBotTurn) => void
      /** When the chat's planned Codex sleep ends, or ended; it writes no journal row. */
      sleepingUntil?: (sessionId: string) => number | undefined
    },
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    private readonly now: () => number = Date.now
  ) {}

  /** A working edge starts the watch, an attention edge (a prompt waiting on a person) pauses it,
   *  and any other edge ends it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    const existing = this.watches.get(sessionId)
    if (status === 'attention' || (status === 'working' && existing)) {
      if (existing) {
        existing.attention = status === 'attention'
        existing.activityAt = this.now()
        this.schedule(sessionId, existing)
      }
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    if (!this.deps.watches(sessionId)) {
      return
    }
    const watch: Watch = {
      activityAt: this.now(),
      tools: new Set(),
      prompts: new Set(),
      attention: false,
      seeding: true,
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    const unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      (state) => {
        if (state === 'ended') {
          this.end(sessionId)
        } else if (state === 'ready') {
          watch.seeding = false
          this.schedule(sessionId, watch)
        }
      },
      // A child agent's running tool is work too, also after a reset or reattach. An incomplete
      // scan keeps the watch paused: an empty tool set then proves nothing.
      'any'
    )
    if (this.watches.get(sessionId) !== watch) {
      unsubscribe()
      return
    }
    // An agent still retrying a busy provider is working, though its journal stays quiet.
    const stopRetries = this.journal.observeRetries?.(sessionId, () =>
      this.retried(sessionId, watch)
    )
    watch.unsubscribe = () => {
      stopRetries?.()
      unsubscribe()
    }
  }

  private retried(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) === watch) {
      watch.activityAt = this.now()
      watch.fired = undefined
      this.schedule(sessionId, watch)
    }
  }

  /** Whether `turn` is still the silent one: same turn, no tool or prompt since, past the limit. */
  stillHung(sessionId: string, turn: HungBotTurn): boolean {
    const watch = this.watches.get(sessionId)
    if (watch && this.countSleep(sessionId, watch)) {
      watch.fired = undefined
      this.schedule(sessionId, watch)
    }
    return (
      watch !== undefined &&
      this.quiet(watch)?.turnItemId === turn.turnItemId &&
      this.now() - watch.activityAt >= BOT_CHAT_STALL_MS
    )
  }

  /** A Stop of `turn` that failed: the turn may be reported again after another silent stretch. */
  rearm(sessionId: string, turn: HungBotTurn): void {
    const watch = this.watches.get(sessionId)
    if (watch?.fired === turn.turnItemId) {
      watch.fired = undefined
      watch.activityAt = this.now()
      this.schedule(sessionId, watch)
    }
  }

  end(sessionId: string): void {
    const watch = this.watches.get(sessionId)
    if (watch) {
      this.watches.delete(sessionId)
      watch.cancelTimer?.()
      watch.unsubscribe()
    }
  }

  dispose(): void {
    for (const sessionId of this.watches.keys()) {
      this.end(sessionId)
    }
  }

  private changed(
    sessionId: string,
    watch: Watch,
    items: readonly AgentJournalRenderItem[] | null,
    removed?: readonly string[]
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    watch.activityAt = this.now()
    // Activity after a report starts a new silent stretch, which may be reported again.
    watch.fired = undefined
    if (!items) {
      watch.seeding = true
      watch.turn = undefined
      watch.tools.clear()
      watch.prompts.clear()
    }
    for (const item of items ?? []) {
      const { body, itemId } = item
      const turn = readAgentJournalTurn(body)
      if (turn && isRootAgentJournalItem(item)) {
        if (turn.state === 'running') {
          watch.turn = { turnItemId: itemId, turnId: turn.turnId }
        } else if (watch.turn?.turnItemId === itemId) {
          watch.turn = undefined
        }
      }
      if (body.kind === 'tool-call' && body.state === 'running') {
        watch.tools.add(itemId)
      } else {
        watch.tools.delete(itemId)
      }
      if (
        (body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending'
      ) {
        watch.prompts.add(itemId)
      } else {
        watch.prompts.delete(itemId)
      }
    }
    for (const id of removed ?? []) {
      watch.tools.delete(id)
      watch.prompts.delete(id)
    }
    this.schedule(sessionId, watch)
  }

  private stalled(watch: Watch): HungBotTurn | undefined {
    const turn = this.quiet(watch)
    return turn && watch.fired !== turn.turnItemId ? turn : undefined
  }

  /** The running turn while nothing it does is work: no tool, no prompt, nobody asked. */
  private quiet(watch: Watch): HungBotTurn | undefined {
    const { turn } = watch
    return turn &&
      !watch.seeding &&
      !watch.attention &&
      watch.tools.size === 0 &&
      watch.prompts.size === 0
      ? turn
      : undefined
  }

  private schedule(sessionId: string, watch: Watch): void {
    watch.cancelTimer?.()
    watch.cancelTimer = undefined
    if (this.watches.get(sessionId) !== watch || !this.stalled(watch)) {
      return
    }
    const delay = Math.max(0, watch.activityAt + BOT_CHAT_STALL_MS - this.now())
    watch.cancelTimer = this.setTimer(() => {
      watch.cancelTimer = undefined
      this.elapsed(sessionId, watch)
    }, delay)
  }

  /** The silent stretch starts when a planned sleep ends, as for a worker's model wait. */
  private countSleep(sessionId: string, watch: Watch): boolean {
    const sleepEnd = this.deps.sleepingUntil?.(sessionId) ?? 0
    if (sleepEnd <= watch.activityAt) {
      return false
    }
    watch.activityAt = Math.min(sleepEnd, this.now())
    return true
  }

  private elapsed(sessionId: string, watch: Watch): void {
    const turn = this.watches.get(sessionId) === watch ? this.stalled(watch) : undefined
    if (!turn) {
      return
    }
    this.countSleep(sessionId, watch)
    if (this.now() - watch.activityAt < BOT_CHAT_STALL_MS) {
      this.schedule(sessionId, watch)
      return
    }
    watch.fired = turn.turnItemId
    this.deps.hung(sessionId, turn)
  }
}
