// What the thread status lines reach: the link store, the cloud, the reply outbox and the clock.
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import { slackMirrorAvailable } from '../../../shared/connectors/slack-mirror-state'
import type { LeaveLinesCloud } from '../external-conversation-leave-lines'
import type { ExternalConversationLinkStore } from '../external-conversation-links'
import type { ConversationWorkerView } from '../external-conversation-worker-view'
import {
  decideThreadStatus,
  threadStatusCutUsable,
  threadStatusLimit,
  threadStatusLimitMayHold,
  type ThreadStatusCut,
  type ThreadStatusDecision,
  type ThreadStatusInput,
  type ThreadStatusLimit
} from './thread-status-decide'

type Thread = Pick<ExternalConversationLink, 'source' | 'externalId'>

export type ThreadStatusCloud = Pick<LeaveLinesCloud, 'cloudFeatures' | 'turnEndPending'> & {
  /** As leave lines post; a refusal may say when to try again. */
  reply: (
    ...args: Parameters<LeaveLinesCloud['reply']>
  ) => Promise<
    | { ok: true }
    | { ok: false; status: number | null; error: string | null; retryAfterMs?: number | null }
  > | null
}

export type ThreadStatusDeps = {
  store: ExternalConversationLinkStore
  /** Null while no client runs: lines wait. */
  cloud: () => ThreadStatusCloud | null
  /** Saves pending store writes to disk; a line is saved before it is sent. */
  flush?: () => Promise<void>
  /** Whether the reply outbox still holds `turnId`'s answer in the thread. Rejects when it can't tell. */
  answerPending?: (
    link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'sessionId'>,
    turnId: number
  ) => Promise<boolean>
  /** The pane's running turn (its id is its start), null when none runs. */
  runningTurn: (paneKey: string) => number | null
  /** The bot is paused or gone. */
  botRefused?: (botId: string) => boolean
  /** A chat session's usage limit as its host has it now, with no I/O; null when none. */
  usageLimitOf?: (sessionId: string) => ThreadStatusCut | null
  /** The zone a reset's time is told in; the host's by default. */
  timeZone?: string
  now?: () => number
  setTick?: (run: () => void, ms: number) => { cancel: () => void }
}

export function unrefTimer(timer: ReturnType<typeof setTimeout>): { cancel: () => void } {
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

export function idOf(link: Thread): string {
  return JSON.stringify([link.source, link.externalId])
}

/** A Slack bot thread or DM that isn't muted, blocked or its bot's refused. */
export function threadStatusEligible(
  deps: Pick<ThreadStatusDeps, 'botRefused'>,
  link: ExternalConversationLink
): boolean {
  return (
    slackMirrorAvailable(link) &&
    !link.muted &&
    !link.mirrorBlocked &&
    !(link.bot && deps.botRefused?.(link.bot.botId))
  )
}

/** The usage limit the thread's idle workers wait on now, read afresh for every decision: nothing
 *  is read unless the workers are idle with nothing under them, and no worker once the thread's own
 *  chat names one or a worker can't. */
export function threadStatusLimitNow(
  deps: Pick<ThreadStatusDeps, 'usageLimitOf' | 'timeZone'>,
  link: Pick<ExternalConversationLink, 'sessionId'>,
  view: ConversationWorkerView | undefined,
  now: number
): ThreadStatusLimit | null {
  const read = deps.usageLimitOf
  if (!view || !read || !threadStatusLimitMayHold(view)) {
    return null
  }
  const bot = read(link.sessionId)
  const workers: (ThreadStatusCut | null)[] = []
  if (!threadStatusCutUsable(bot, now)) {
    for (const id of view.liveSessions) {
      const cut = id === null ? null : read(id)
      workers.push(cut)
      if (!threadStatusCutUsable(cut, now)) {
        break
      }
    }
  }
  const chosen = threadStatusLimit(view, bot, workers, now)
  return (
    chosen && {
      agent: chosen.agent,
      resetsAt: chosen.resetsAt,
      timeZone: deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    }
  )
}

/** The decision for a thread now; its usage limit, which only words a line, is read only for a
 *  line that is due. */
export function decideThreadStatusNow(
  deps: Pick<ThreadStatusDeps, 'usageLimitOf' | 'timeZone'>,
  link: Pick<ExternalConversationLink, 'sessionId'> | undefined,
  input: Omit<ThreadStatusInput, 'limit' | 'view'> & { view: ConversationWorkerView | undefined }
): ThreadStatusDecision {
  const plain = decideThreadStatus(input)
  const limit =
    link && plain.kind === 'post' ? threadStatusLimitNow(deps, link, input.view, input.now) : null
  return limit ? decideThreadStatus({ ...input, limit }) : plain
}

const TICK_MS = 60_000

/** One tick a minute while some thread is armed; each tick evaluates every armed thread. */
export class ThreadStatusTicks {
  private timer: { cancel: () => void } | null = null

  constructor(
    private readonly setTick: ThreadStatusDeps['setTick'],
    private readonly armed: () => readonly Thread[],
    private readonly evaluate: (thread: Thread) => Promise<void>
  ) {}

  start(): void {
    if (this.timer || this.armed().length === 0) {
      return
    }
    const tick = () => {
      this.timer = null
      for (const thread of this.armed()) {
        void this.evaluate(thread)
      }
      this.start()
    }
    this.timer = this.setTick ? this.setTick(tick, TICK_MS) : unrefTimer(setTimeout(tick, TICK_MS))
  }
}
