// Starts each bot's nightly Tidy-up, after Look around's runner: a tool-free conversation in the
// bot's home whose reply is a draft, which Orca checks and writes through the memory record, so the
// run is one History row whose Undo puts MEMORY.md back. Files in memory/ are written first.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { randomUUID } from 'node:crypto'
import { botMemoryDate } from '../../shared/bot-memory-lines'
import { tidyUpSupported, type Bot } from '../../shared/bot-types'
import { botTidyUp, tidyUpChangeCount, type TidyNowRefusal } from '../../shared/bots/bot-tidy-up'
import {
  type BackgroundRunWatch,
  stopIfKept,
  runGate,
  type RunStart,
  startWithinLimit,
  watchBackgroundRun
} from './bot-background-run'
import { failedLooksInARow, LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import { withoutBackgroundRun } from './bot-look-around-state'
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import {
  beginTidyUp,
  type BotTidyUpState,
  endTidyUp,
  TIDY_UP_FAILURES,
  TIDY_UP_FIRST_LOOKBACK_MS,
  TIDY_UP_RUN_LIMIT_MS,
  tidyUpOfferedNow,
  tidyUpOwed,
  tidyUpRunSummary,
  type TidyUpApplied,
  tidyNowRefusal,
  tidyUpState
} from './bot-memory-tidy-up'
import { tidyUpFailureIsQuiet, tidyUpRunsSinceOn } from './bot-memory-tidy-up-failures'
import { memoryFitsOps } from './bot-memory-ops-pilot'
import { tidyUpFormat } from './bot-memory-tidy-up-format'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { salvageCandidateTest } from './bot-memory-salvage'
import { BotTidyUpSlots, refuseWhileHostShutsDown, TidyUpReads } from './bot-tidy-up-slots'
import { readTidyUpHome } from './bot-memory-tidy-up-home-reads'
import { abandonedTidyUps } from './bot-memory-tidy-up-abandoned'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

import { type TidyUpFailed as Failed, tidyUpReply } from './bot-memory-tidy-up-reply'

type Ended = Failed | { through: number }
const TIDY_UP_ASLEEP: Failed = { error: TIDY_UP_FAILURES.asleep, alerted: false, asleep: true }

export class BotTidyUpRunner {
  /** Runs this process started; only a recorded run outside it was cut off by a restart. */
  private readonly ownSessions = new Set<string>()
  /** Taken after a run reads its chats, before its time limit starts. */
  readonly slots = new BotTidyUpSlots((botId) => this.deps.changed?.(botId))
  private ticking = false
  private checkedAbandoned = false

  constructor(private readonly deps: BotTidyUpRunnerDeps) {}

  /** `next` returns null to leave the state as it is. */
  private change(botId: string, next: (state: BotTidyUpState) => BotTidyUpState | null): void {
    this.deps.store.update(botId, (state) => {
      const tidyUp = next(tidyUpState(state))
      return { state: tidyUp ? { ...state, tidyUp } : state, result: null }
    })
  }

  /** None of the bot's conversations is running a turn, and it may tidy at all. */
  private idle(bot: Bot): boolean {
    return !bot.paused && tidyUpSupported(bot.agent) && !this.deps.busy(bot)
  }

  /** Settings' and the phone's Tidy now: a run now, on whatever chats are new, even none. */
  tidyNow(botId: string): { started: true } | { refused: TidyNowRefusal } {
    const bot = this.deps.bots().find((entry) => entry.id === botId)
    const waiting = bot !== undefined && this.slots.waiting(bot.id)
    const refusal = tidyNowRefusal(bot, {
      running: bot ? this.slots.holds(bot.id) && !waiting : false,
      busy: bot ? this.deps.busy(bot) : false
    })
    if (!bot || refusal) {
      return { refused: refusal ?? 'not_found' }
    }
    // A run waiting for a slot becomes this Tidy now, and goes next.
    if (waiting) {
      this.slots.promote(bot.id)
    } else {
      void this.run(bot, 'now')
    }
    return { started: true }
  }

  /** Called on the automation scheduler's tick. */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      const now = this.deps.now()
      const bots = this.deps.bots()
      this.closeAbandoned(bots, now)
      bots
        .filter((bot) => tidyUpOfferedNow(bot, tidyUpState(this.deps.store.get(bot.id)), now))
        .forEach((bot) => this.change(bot.id, (state) => tidyUpOfferedNow(bot, state, now)))
      // Never in a dark wake, where the host sleeps again within seconds. Read every tick while
      // a bot tidies, so the awake clock keeps sampling and sees a sleep without power events.
      const settled = bots.some((bot) => botTidyUp(bot).on) && this.deps.power.settled()
      const due = () => bots.filter((bot) => this.scheduledMayStart(bot, now))
      // Read only when a run is due: on a Mac it asks the system whether this is a full wake.
      if (settled && due().length > 0 && (await this.deps.power.checkFullWake())) {
        due().forEach((bot) => void this.run(bot, 'scheduled'))
      }
    } finally {
      this.ticking = false
    }
  }

  private scheduledMayStart(bot: Bot, now: number, sessionId?: string): boolean {
    const state = tidyUpState(this.deps.store.get(bot.id))
    // A run being admitted is in the state already; its own slot is judged without it.
    const before = sessionId ? withoutBackgroundRun(state, sessionId) : state
    return (
      (sessionId !== undefined || !this.slots.holds(bot.id)) &&
      tidyUpOwed(bot, before, now) &&
      this.idle(bot)
    )
  }

  /** A run recorded without an end that this process never started was cut off by a restart. */
  private closeAbandoned(bots: readonly Bot[], now: number): void {
    if (this.checkedAbandoned) {
      return
    }
    this.checkedAbandoned = true
    const cutOff = { error: TIDY_UP_FAILURES.unfinished, alerted: false }
    for (const { botId, sessionId } of abandonedTidyUps(bots, this.deps.store, this.ownSessions)) {
      this.change(botId, (state) => endTidyUp(state, sessionId, now, cutOff))
    }
  }

  /** One run of the bot's at a time: the bot is held from here, before anything is awaited, until
   *  the run ends, so a scheduled run and Tidy now can't both start. */
  private async run(bot: Bot, by: 'scheduled' | 'now'): Promise<void> {
    this.slots.hold(bot.id)
    const sessionId = randomUUID()
    this.ownSessions.add(sessionId)
    const folder = this.deps.homeFolder(bot)
    let watch: BackgroundRunWatch | null = null
    let ended: Ended = { error: TIDY_UP_FAILURES.couldNotStart, alerted: false }
    let begun = false
    let before: BotTidyUpState | undefined
    let start: RunStart | undefined
    const waiting = { now: by === 'now' }
    const gate = runGate(this.deps.power, {
      get scheduled() {
        return !waiting.now
      },
      // At its opening message and delivery, the bot as it is now still owes the run.
      mayStart: () =>
        this.deps
          .bots()
          .some(
            (now) => now.id === bot.id && this.scheduledMayStart(now, this.deps.now(), sessionId)
          )
    })
    let applied: TidyUpApplied | null = null
    let historyRows: BotMemoryHistoryRow[] = []
    let startedAt = this.deps.now()
    /** Its chats are read up to here, so a wait for a slot never skips chats spoken during it. */
    let readAt = startedAt
    let chatCount = 0
    let releaseSlot: (() => void) | undefined
    let reads: TidyUpReads | undefined
    /** Ends a run that began but could not go on, saying why. */
    const stop = (error: string): void => {
      this.change(bot.id, (state) => beginTidyUp(state, sessionId, startedAt))
      begun = true
      ended = { error, alerted: false }
    }
    try {
      const at = tidyUpState(this.deps.store.get(bot.id))
      const readFrom = at.through ?? at.firstFrom ?? startedAt - TIDY_UP_FIRST_LOOKBACK_MS
      // Before any run applied, where reading starts is kept first, so a run that fails, can't
      // read its chats, or is cut off by a restart never moves the next one's start later.
      if (at.through === undefined && at.firstFrom === undefined) {
        this.change(bot.id, (state) => ({ ...state, firstFrom: readFrom }))
      }
      const readChats = () =>
        this.deps.newChats(bot, readFrom).catch((error: unknown) => {
          console.warn('[bots] tidy-up could not read its chats', error)
          return null
        })
      let chats = await readChats()
      // Unread chats are never skipped: the watermark stays, and a scheduled run tries again on a
      // later tick. Tidy now says why it stopped.
      if (chats === null) {
        if (by === 'now') {
          stop(TIDY_UP_FAILURES.unreadChats)
        }
        return
      }
      if (chats.length === 0 && by === 'scheduled') {
        this.change(bot.id, (state) => ({ ...state, checkedAt: startedAt }))
        return
      }
      chatCount = chats.length
      // Tidy now goes ahead of scheduled runs still waiting; only the run itself holds a slot.
      releaseSlot = await this.slots.take(bot.id, waiting)
      // Every read with the slot held is cut off at the run's limit: one that never settles ends
      // the run, and only its end frees the slot, so no cut-off run can start late beside others.
      reads = new TidyUpReads(this.deps.power, TIDY_UP_RUN_LIMIT_MS)
      // Memory is read with the slot held, so a long wait never works from an old copy.
      const { memory, files, pilot, names } = await readTidyUpHome(reads, this.deps, folder)
      // A Tidy now that waited reads again, so chats spoken while it waited are in it.
      if (waiting.now && this.deps.now() > readAt) {
        readAt = this.deps.now()
        chats = await reads.read(readChats())
        if (chats === null) {
          return stop(TIDY_UP_FAILURES.unreadChats)
        }
        chatCount = chats.length
      }
      reads.end()
      // The bot as it is after the wait and every read, as near the start as it can be: an owner
      // turn may have begun, it may be paused or gone, or no longer owe a scheduled run.
      const current = this.deps.bots().find((entry) => entry.id === bot.id)
      if (
        !current ||
        isHostShuttingDown() ||
        (waiting.now
          ? !this.idle(current)
          : !this.scheduledMayStart(current, this.deps.now(), sessionId))
      ) {
        return
      }
      // A pilot bot never falls back to the whole-file reply: it waits until its file fits.
      if (pilot && !memoryFitsOps(memory)) {
        return stop(TIDY_UP_FAILURES.notListLines)
      }
      startedAt = this.deps.now()
      const today = botMemoryDate(new Date(startedAt))
      // Recorded before the session exists, so its launch already knows it gets no tools.
      this.change(bot.id, (state) => beginTidyUp((before = state), sessionId, startedAt))
      begun = true
      // The ten minutes run from here, through the reply; the apply after is local and is never
      // cut off midway, though a sleep in it still makes the run missed.
      watch = watchBackgroundRun(this.deps.power, sessionId)
      const exempt = pilot ? salvageCandidateTest(names) : undefined
      const format = tidyUpFormat({ memory, files, chats, today, pilot, exempt })
      start = startWithinLimit(
        watch,
        {
          setup: () => this.deps.watchTurns(),
          start: async () => {
            await gate.beforeFirstMessage()
            // Setup awaited since the last check: a host shutting down now gets no session.
            refuseWhileHostShutsDown()
            const send = await this.deps.sessions.startConversation(current, {
              sessionId,
              text: format.prompt,
              beforeFirstMessage: gate.beforeFirstMessage,
              beforeDelivery: gate.beforeDelivery,
              title: 'Tidy-up',
              actsFor: { actsFor: [...OWNER_ACTS_FOR] }
            })
            gate.afterStart()
            return send
          },
          stopTurn: () => this.deps.stopTurn(sessionId)
        },
        TIDY_UP_RUN_LIMIT_MS
      )
      gate.attach(start)
      const reply = await tidyUpReply(watch, this.deps, sessionId, start)
      const outcome =
        'error' in reply
          ? reply
          : await format.apply(this.deps, { botId: bot.id, folder, reply: reply.text })
      if ('error' in outcome) {
        ended = outcome
      } else {
        applied = outcome
        // The status move applied but the ops failed: kept as a failure, its chats read again.
        ended = outcome.opsFailed
          ? { error: outcome.opsFailed, alerted: false }
          : { through: readAt }
        // Applied, so the run can start nothing more: its slot goes before the row read.
        releaseSlot?.()
        // Its own row, read now: a summary without it only loses its Undo link.
        historyRows = await this.deps.memory.history(bot.id).catch(() => [])
      }
    } catch (error) {
      // Reads cut off at the limit: a run that timed out, kept so the owner sees why.
      if (!begun && reads?.timedOut()) {
        stop(TIDY_UP_FAILURES.timedOut)
      }
      if (!gate.deferred()) {
        console.warn('[bots] tidy-up could not run', error)
      }
      await stopIfKept(gate, this.deps, sessionId, start)
    } finally {
      reads?.end()
      // First, so nothing that fails while recording the run can keep its slot.
      releaseSlot?.()
      gate.finish()
      start?.dispose()
      const deferred = gate.deferred()
      // Slept during a run that then failed, however it failed: missed, its chats kept to retry.
      ended = !deferred && 'error' in ended && watch?.slept() ? TIDY_UP_ASLEEP : ended
      watch?.end()
      if (deferred) {
        this.change(bot.id, (state) => withoutBackgroundRun(state, sessionId, before))
        void this.deps.sessions.release(sessionId)
      } else if (begun) {
        const at = { startedAt, chats: chatCount, now: this.deps.now() }
        const summary = applied && tidyUpRunSummary(historyRows, applied, at)
        this.change(bot.id, (state) => {
          const quiet =
            'error' in ended &&
            ended.alerted &&
            tidyUpFailureIsQuiet(state, this.current(bot), sessionId)
          const ending = quiet ? { ...ended, alerted: false } : ended
          const closed = endTidyUp(state, sessionId, this.deps.now(), ending)
          // Once a run applied, its watermark is where reading starts.
          const { firstFrom: _firstFrom, ...onward } = closed
          const next = 'through' in ending ? onward : closed
          return summary ? { ...next, last: summary } : next
        })
        if (summary) {
          this.deps.noteTidied(bot, { botId: bot.id, changes: tidyUpChangeCount(summary) })
        }
        void this.deps.sessions.release(sessionId)
      }
      this.slots.drop(bot.id)
      this.ownSessions.delete(sessionId)
    }
    const runs = tidyUpRunsSinceOn(tidyUpState(this.deps.store.get(bot.id)), this.current(bot))
    if (
      !gate.deferred() &&
      'error' in ended &&
      failedLooksInARow(runs) >= LOOK_FAILURES_TO_TURN_OFF
    ) {
      await this.deps.turnOff(bot, ended.error).catch((error: unknown) => {
        console.warn('[bots] could not turn off a failing Tidy-up', error)
      })
    }
  }

  /** The bot as its settings are now, since the owner may turn Tidy-up off and on during a run. */
  private current(bot: Bot): Bot {
    return this.deps.bots().find((entry) => entry.id === bot.id) ?? bot
  }
}

export type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
