import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botTurns, runtimeBotAutomationSessions } from './runs/bot-automation-sessions'
import { systemBackgroundRunPower } from './automations/bot-background-run-power'
import {
  awaitRunEnd,
  runGate,
  startWithinLimit,
  stopIfKept,
  watchBackgroundRun,
  type RunStart
} from './automations/bot-background-run'
import { withBackgroundRun } from './automations/bot-background-run-history'
import { watchBotTurnEnds } from './runs/bot-run-turn-watch'
import { requireStructuredHostUnlessShuttingDown } from './hosts/bot-structured-host'
import { homeSummaryPrompt, homeSummaryText, type HomeSummarySource } from './bot-home-summary'
import { isHostShuttingDown } from '../host/host-shutdown-state'
import { watchHomeSummarySource } from './bot-home-summary-source-watch'

const RETRY_MS = 15 * 60_000
const RUN_LIMIT_MS = 5 * 60_000
export type PreparedHomeSummary = {
  bot: Bot
  source: HomeSummarySource
  runSessionId: string
  text: string
}
type Queue = { running: boolean; ready: PreparedHomeSummary | null }
const queues = new WeakMap<OrcaRuntimeService, Queue>()

export function homeSummaryQueue(runtime: OrcaRuntimeService): Queue {
  let queue = queues.get(runtime)
  if (!queue) {
    queue = { running: false, ready: null }
    queues.set(runtime, queue)
  }
  return queue
}

export function expireHomeSummary(runtime: OrcaRuntimeService, bots: readonly Bot[]): void {
  const queue = homeSummaryQueue(runtime)
  if (
    queue.ready &&
    (Date.now() - queue.ready.source.capturedAt > RETRY_MS ||
      !bots.some(
        (bot) =>
          bot === queue.ready?.bot &&
          bot.homeRotation?.setting.on &&
          bot.homeRotation.setting.summarizeContext
      ))
  ) {
    queue.ready = null
  }
}

export function homeSummaryMayPrepare(runtime: OrcaRuntimeService, bot: Bot): boolean {
  const queue = homeSummaryQueue(runtime)
  const runs = runtime.parts.bots.lookAround.get(bot.id).homeSummary?.runs ?? []
  return (
    !queue.running &&
    !queue.ready &&
    !runtime.parts.bots.unsettledBotSessions.has(bot.id, botTurns.running) &&
    !runs.some((run) => run.endedAt === undefined && botTurns.running(run.sessionId)) &&
    Date.now() - (runs.at(-1)?.startedAt ?? 0) >= RETRY_MS
  )
}

/** Called only after Home's admission locks have been released. One run and one receipt per host. */
export function prepareHomeSummary(
  runtime: OrcaRuntimeService,
  bot: Bot,
  source: HomeSummarySource,
  allowed: () => boolean
): void {
  if (!homeSummaryMayPrepare(runtime, bot) || !allowed()) {
    return
  }
  const queue = homeSummaryQueue(runtime)
  queue.running = true
  void runHomeSummary(runtime, bot, source, allowed)
    .then((ready) => {
      queue.ready = ready
    })
    .catch(() => console.warn('[bots] Home context summary deferred:', bot.id))
    .finally(() => {
      queue.running = false
    })
}

async function runHomeSummary(
  runtime: OrcaRuntimeService,
  bot: Bot,
  source: HomeSummarySource,
  allowed: () => boolean
): Promise<PreparedHomeSummary | null> {
  const sessionId = randomUUID()
  const power = systemBackgroundRunPower()
  const watch = watchBackgroundRun(power, sessionId)
  const setupWithinLimit = <T>(pending: Promise<T>) => {
    void pending.catch(() => undefined)
    return watch.limit(pending, RUN_LIMIT_MS)
  }
  const sessions = runtimeBotAutomationSessions(runtime, { refuseDuringShutdown: true })
  const turnHost = { stopTurn: botTurns.stop, turnRunning: botTurns.running }
  let sourceCurrent = allowed
  const gate = runGate(power, {
    scheduled: true,
    mayStart: () => sourceCurrent() && !isHostShuttingDown()
  })
  let start: RunStart | undefined
  let unwatchSource: (() => void) | undefined
  let error = 'Home context summary did not complete.'
  try {
    runtime.parts.bots.lookAround.update(bot.id, (state) => ({
      state: {
        ...state,
        homeSummary: withBackgroundRun(state.homeSummary ?? { runs: [] }, sessionId, Date.now(), 10)
      },
      result: undefined
    }))
    if ((await setupWithinLimit(runtime.parts.bots.lookAround.requireFlushed())) === 'timed_out') {
      return null
    }
    const host = await setupWithinLimit(requireStructuredHostUnlessShuttingDown(runtime))
    if (host === 'timed_out') {
      return null
    }
    const original = await setupWithinLimit(host.conversation(source.sessionId))
    if (original === 'timed_out') {
      return null
    }
    sourceCurrent = () => {
      const live = resolveLineageRunningSession(
        conversationRecordReader(host.deps.store),
        bot.chatSessionId ?? ''
      )
      return (
        allowed() &&
        !original.journal.isClosed &&
        live.kind === 'here' &&
        live.sessionId === source.sessionId &&
        host.reads.subscriberCount(source.sessionId) === 0 &&
        sameJournalCursor(source.cursor, original.journal.cursor())
      )
    }
    const sourceWatch = watchHomeSummarySource(host, source.sessionId, sourceCurrent, gate.finish)
    unwatchSource = sourceWatch.dispose
    const beforeFirstMessage = async () => {
      await gate.beforeFirstMessage()
      const work = await host.currentWork(source.sessionId)
      if (!work || work.working() || work.hasActionablePrompt() || !sourceCurrent()) {
        throw new Error('Home changed before summary delivery.')
      }
    }
    start = startWithinLimit(
      watch,
      {
        setup: async () => watchBotTurnEnds(host),
        start: async () => {
          await beforeFirstMessage()
          const send = await sessions.startConversation(bot, {
            sessionId,
            text: homeSummaryPrompt(source),
            title: 'Home context summary',
            actsFor: { actsFor: [...OWNER_ACTS_FOR] },
            beforeFirstMessage,
            beforeDelivery: gate.beforeDelivery
          })
          gate.afterStart()
          return send
        },
        stopTurn: () => botTurns.stop(sessionId)
      },
      RUN_LIMIT_MS
    )
    gate.attach(start)
    const ended = await Promise.race([
      awaitRunEnd(watch, turnHost, sessionId, start),
      sourceWatch.changed
    ])
    if (
      ended === 'stale' ||
      ended === 'timed_out' ||
      !('outcome' in ended) ||
      ended.outcome !== 'success' ||
      ended.backgroundTimedOut ||
      watch.slept() ||
      !sourceCurrent()
    ) {
      return null
    }
    const text = homeSummaryText(ended.message, source)
    error = ''
    return { bot, source, runSessionId: sessionId, text }
  } catch {
    console.warn('[bots] Home summary failed:', bot.id)
    return null
  } finally {
    gate.finish()
    unwatchSource?.()
    try {
      await stopIfKept(gate, turnHost, sessionId, start)
    } finally {
      start?.dispose()
      watch.end()
      runtime.parts.bots.lookAround.update(bot.id, (state) => ({
        state: {
          ...state,
          homeSummary: {
            ...(state.homeSummary ?? { runs: [] }),
            runs: (state.homeSummary?.runs ?? []).map((run) =>
              run.sessionId === sessionId
                ? { ...run, endedAt: Date.now(), ...(error ? { error } : {}) }
                : run
            )
          }
        },
        result: undefined
      }))
      runtime.parts.bots.unsettledBotSessions.finish(
        bot.id,
        sessionId,
        botTurns.running,
        sessions.release
      )
    }
  }
}
