// Non-blocking periodic sweep for expired per-bot temp entries (never auto-moves files out of bot homes).
import type { Bot } from '#shared/bot-types'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { runBotTempCleanup } from './bot-temp-cleanup-service'

/** Delay first sweep after startup to avoid competing with profile hydration. */
const BOT_TEMP_CLEANUP_FIRST_DELAY_MS = 2 * 60_000
/** Interval between automatic expired-temp sweeps. */
const BOT_TEMP_CLEANUP_INTERVAL_MS = 6 * 60 * 60_000

type BotTempCleanupSchedulerDeps = {
  listBots: () => readonly Bot[]
  getBot?: (botId: string) => Bot | undefined
  botsEnabled: () => boolean
  homeDirOf: (bot: Bot) => string
  tempDirOf: (botId: string) => string
  now?: () => number
  firstDelayMs?: number
  intervalMs?: number
  onBotError?: (botId: string, error: unknown) => void
}

type BotTempCleanupSweepSummary = {
  botsSwept: number
  deletedEntries: number
  skippedEntries: number
  failedBots: number
}

export class BotTempCleanupScheduler {
  private readonly now: () => number
  private readonly firstDelayMs: number
  private readonly intervalMs: number
  private startedAt: number | null = null
  private lastSweepAt: number | null = null
  private inFlight: Promise<BotTempCleanupSweepSummary> | null = null

  constructor(private readonly deps: BotTempCleanupSchedulerDeps) {
    this.now = deps.now ?? Date.now
    this.firstDelayMs = deps.firstDelayMs ?? BOT_TEMP_CLEANUP_FIRST_DELAY_MS
    this.intervalMs = deps.intervalMs ?? BOT_TEMP_CLEANUP_INTERVAL_MS
  }

  /** Sweeps expired temp files for every bot with tempRetentionDays configured; never moves home files. */
  async sweepOnce(isStopped: () => boolean = () => false): Promise<BotTempCleanupSweepSummary> {
    if (this.inFlight) {
      return this.inFlight
    }
    const run = this.executeSweep(isStopped)
    this.inFlight = run
    try {
      return await run
    } finally {
      this.inFlight = null
    }
  }

  /** Called from the automation scheduler tick; enforces startup delay and sweep interval. */
  async tick(): Promise<BotTempCleanupSweepSummary | null> {
    if (this.inFlight || isHostShuttingDown() || !this.deps.botsEnabled()) {
      return null
    }
    const current = this.now()
    if (this.startedAt === null) {
      this.startedAt = current
      if (this.firstDelayMs > 0) {
        return null
      }
    }
    if (this.lastSweepAt === null && current - this.startedAt < this.firstDelayMs) {
      return null
    }
    if (this.lastSweepAt !== null && current - this.lastSweepAt < this.intervalMs) {
      return null
    }
    this.lastSweepAt = current
    return this.sweepOnce(() => isHostShuttingDown())
  }

  /** Standalone non-blocking timer alternative using self-rescheduling setTimeout. */
  start(): () => void {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const arm = (delayMs: number): void => {
      if (stopped) {
        return
      }
      timer = setTimeout(() => {
        void this.sweepOnce(() => stopped || isHostShuttingDown()).finally(() =>
          arm(this.intervalMs)
        )
      }, delayMs)
      timer.unref?.()
    }
    arm(this.firstDelayMs)
    return () => {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
  }

  private resolveCurrentBot(botId: string): Bot | undefined {
    if (this.deps.getBot) {
      return this.deps.getBot(botId)
    }
    return this.deps.listBots().find((bot) => bot.id === botId)
  }

  private async executeSweep(isStopped: () => boolean): Promise<BotTempCleanupSweepSummary> {
    const summary: BotTempCleanupSweepSummary = {
      botsSwept: 0,
      deletedEntries: 0,
      skippedEntries: 0,
      failedBots: 0
    }
    if (!this.deps.botsEnabled()) {
      return summary
    }
    const candidateIds = this.deps
      .listBots()
      .filter((bot) => typeof bot.tempRetentionDays === 'number' && bot.tempRetentionDays >= 1)
      .map((bot) => bot.id)
    for (const botId of candidateIds) {
      if (isStopped() || !this.deps.botsEnabled()) {
        break
      }
      const currentBot = this.resolveCurrentBot(botId)
      if (
        !currentBot ||
        typeof currentBot.tempRetentionDays !== 'number' ||
        currentBot.tempRetentionDays < 1
      ) {
        continue
      }
      try {
        const result = await runBotTempCleanup({
          botId: currentBot.id,
          homeDir: this.deps.homeDirOf(currentBot),
          tempDir: this.deps.tempDirOf(currentBot.id),
          retentionDays: currentBot.tempRetentionDays,
          pinnedHomeFiles: currentBot.pinnedHomeFiles,
          dryRun: false,
          moveHomeClutter: false,
          cleanExpiredTemp: true,
          now: this.now
        })
        summary.botsSwept += 1
        summary.deletedEntries += result.deletedFromTemp.length
        summary.skippedEntries += result.skipped.length
      } catch (error) {
        summary.failedBots += 1
        this.deps.onBotError?.(botId, error)
      }
    }
    return summary
  }
}
