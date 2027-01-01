// Observe Hermes's local state.db for delegated subagents (delegate_task) when the running
// Hermes ACP server does not yet emit native ACP `subagent_update` events.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { HERMES_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/hermes-child-sessions'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-observers'
import type {
  HermesSubagentSnapshot,
  HermesSubagentsQuery,
  HermesSubagentsReadResult
} from '../foreign-sqlite-readers/hermes-subagents-result'
import { HermesChildQuietClock } from './hermes-child-quiet-clock'
import {
  extractLiveDelegateChildIds,
  HermesChildRoster,
  isDelegateToolTitle,
  isTerminalHermesChildState
} from './hermes-child-roster'
import {
  resolveDefaultHermesHomeAsync,
  resolveHermesActiveProfileHome
} from './hermes-default-home'
import { isRecord } from '#shared/validation/record'

const DEFAULT_TIMING = {
  activePollMs: 1_000,
  initialPollDelayMs: 250,
  pendingSpawnWindowMs: 20_000,
  postCompleteGraceMs: 5_000,
  // Hermes saves a child's heartbeat at most once a minute; this tolerates missed saves.
  idleStaleCutoffMs: 180_000
} as const
const MAX_BACKOFF_MS = 10_000
const MAX_CONSECUTIVE_FAILURES = 5

type HermesChildObserverOptions = Partial<typeof DEFAULT_TIMING> & {
  dbPath?: string
  readSubagents?: (query: HermesSubagentsQuery) => Promise<HermesSubagentsReadResult>
}

async function resolveHermesDbPathAsync(env: Readonly<Record<string, string>>): Promise<string> {
  const explicit = readEnvironmentVariable(env, 'HERMES_HOME')?.trim()
  const baseHome =
    explicit ||
    (await resolveDefaultHermesHomeAsync({
      env,
      directoryExists: (candidate) =>
        stat(candidate).then(
          (info) => info.isDirectory(),
          () => false
        )
    }))
  const activeHome = await resolveHermesActiveProfileHome(baseHome)
  return join(activeHome, 'state.db')
}

// Lazy-loaded so boot-time acp-launch-registry does not eagerly pull foreign-sqlite-reader-spawn.
async function readHermesSubagentsLazy(
  query: HermesSubagentsQuery
): Promise<HermesSubagentsReadResult> {
  const { readHermesSubagentsFromWorker } =
    await import('../foreign-sqlite-readers/foreign-sqlite-reader-spawn')
  return readHermesSubagentsFromWorker(query)
}

class HermesChildSessionObserver implements AcpChildSessionObserver {
  private readonly timing: { [K in keyof typeof DEFAULT_TIMING]: number }
  private readonly readSubagents: (
    query: HermesSubagentsQuery
  ) => Promise<HermesSubagentsReadResult>
  private readonly attachedAtSec: number
  private readonly roster: HermesChildRoster
  private readonly openDelegateCalls = new Set<string>()
  private readonly liveChildIds = new Set<string>()
  private readonly pendingEmits: Record<string, unknown>[] = []
  private pendingEmitIndex = 0
  private dbPathPromise: Promise<string> | null = null
  private seedPromise: Promise<void> | null = null

  private disposed = false
  private nativeSubagentsActive = false
  private started: boolean
  private needsSeed: boolean
  private paused = false
  private active = false
  private pendingActivate = false
  private pollAgain = false
  private pendingUntil = 0
  private consecutiveFailures = 0
  private readonly quiet = new HermesChildQuietClock()
  private activePoll: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerDueAt = 0

  constructor(
    private readonly input: Parameters<AcpChildSessionObserverFactory>[0],
    private readonly options: HermesChildObserverOptions = {}
  ) {
    this.started = input.deferred !== true
    // Only reopened/attached chats (including kept-agent restores) can have pre-existing subagents.
    this.needsSeed = input.reopening ?? input.deferred === true
    this.readSubagents = options.readSubagents ?? readHermesSubagentsLazy
    this.timing = { ...DEFAULT_TIMING, ...options }
    this.attachedAtSec = input.now() / 1000
    this.roster = new HermesChildRoster(input.providerSessionId, (payload) => this.enqueue(payload))
    if (this.needsSeed) {
      this.seedPromise = this.seed()
    }
  }

  observeUpdate(update: unknown): void {
    if (this.disposed || this.nativeSubagentsActive || !isRecord(update)) {
      return
    }
    if (update.sessionUpdate === 'subagent_update') {
      this.muteForNativeSubagents()
      return
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
      return
    }
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : undefined
    const matchesDelegate =
      isDelegateToolTitle(update.title) ||
      isDelegateToolTitle(update.name) ||
      (toolCallId !== undefined && this.openDelegateCalls.has(toolCallId))
    if (!matchesDelegate) {
      return
    }
    this.consecutiveFailures = 0
    this.quiet.reset()
    if (this.needsSeed && 'rawOutput' in update) {
      extractLiveDelegateChildIds(update.rawOutput, this.liveChildIds)
    }
    const terminal = update.status === 'completed' || update.status === 'failed'
    if (toolCallId) {
      if (terminal) {
        this.openDelegateCalls.delete(toolCallId)
      } else {
        this.openDelegateCalls.add(toolCallId)
      }
    }
    this.activate(
      terminal ? 0 : this.timing.initialPollDelayMs,
      terminal ? this.timing.postCompleteGraceMs : this.timing.pendingSpawnWindowMs
    )
  }

  start(): void {
    if (this.disposed || this.nativeSubagentsActive || this.started) {
      return
    }
    this.started = true
    if (!this.paused) {
      this.flushPendingEmits()
    }
    if (this.pendingActivate || this.hasActiveWork()) {
      this.pendingActivate = false
      this.activate(0, this.timing.pendingSpawnWindowMs)
    }
  }

  pause(): void {
    if (this.disposed || this.paused) {
      return
    }
    this.paused = true
    this.pollAgain = false
    this.clearTimer()
  }

  resume(): void {
    if (this.disposed || this.nativeSubagentsActive || !this.paused) {
      return
    }
    this.paused = false
    // Paused time is not silence: the host may have slept with no timer to discount it.
    this.quiet.reset()
    if (!this.started) {
      return
    }
    this.flushPendingEmits()
    if (this.pendingActivate) {
      this.pendingActivate = false
      this.activate(0, this.timing.pendingSpawnWindowMs)
    } else if (this.active) {
      this.triggerImmediatePoll()
    }
  }

  dispose(): void {
    this.disposed = true
    this.paused = this.active = this.pendingActivate = this.pollAgain = false
    this.clearTimer()
    this.roster.clear()
    this.openDelegateCalls.clear()
    this.liveChildIds.clear()
    this.pendingEmits.length = 0
    this.pendingEmitIndex = 0
  }

  private resolveDbPath(): Promise<string> {
    this.dbPathPromise ??= this.options.dbPath
      ? Promise.resolve(this.options.dbPath)
      : resolveHermesDbPathAsync(this.input.launch.env)
    return this.dbPathPromise
  }

  private triggerImmediatePoll(): void {
    if (this.activePoll) {
      this.pollAgain = true
    } else {
      this.clearTimer()
      void this.runPoll()
    }
  }

  private muteForNativeSubagents(): void {
    this.nativeSubagentsActive = true
    this.active = this.pendingActivate = this.pollAgain = false
    this.clearTimer()
    this.pendingEmits.length = 0
    this.pendingEmitIndex = 0
    this.openDelegateCalls.clear()
    this.liveChildIds.clear()
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerDueAt = 0
    }
  }

  private hasPendingEmits(): boolean {
    return this.pendingEmitIndex < this.pendingEmits.length
  }

  private flushPendingEmits(): boolean {
    if (this.disposed || this.nativeSubagentsActive || !this.started || this.paused) {
      return false
    }
    while (this.pendingEmitIndex < this.pendingEmits.length) {
      if (this.disposed || this.nativeSubagentsActive || this.paused) {
        return false
      }
      const next = this.pendingEmits[this.pendingEmitIndex]!
      this.pendingEmitIndex += 1
      this.input.emit(HERMES_CHILD_UPDATE_METHOD, next)
    }
    this.pendingEmits.length = 0
    this.pendingEmitIndex = 0
    return true
  }

  private enqueue(payload: Record<string, unknown>): void {
    if (this.disposed || this.nativeSubagentsActive) {
      return
    }
    if (!this.started || this.paused || this.hasPendingEmits()) {
      this.pendingEmits.push(payload)
      return
    }
    this.input.emit(HERMES_CHILD_UPDATE_METHOD, payload)
  }

  private hasActiveWork(): boolean {
    if (this.input.isParentTurnOpen?.() === false && this.openDelegateCalls.size > 0) {
      // A cancelled or failed turn may drop a terminal tool_call_update; never pin polling forever.
      this.openDelegateCalls.clear()
    }
    return (
      this.openDelegateCalls.size > 0 || this.hasPendingEmits() || this.roster.hasActiveChildren()
    )
  }

  private nextPollDelay(): number | null {
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      return null
    }
    const { activePollMs, idleStaleCutoffMs } = this.timing
    const { unchangedSince, silentSince } = this.quiet
    if (this.input.isParentTurnOpen?.() === false && unchangedSince !== null) {
      const now = this.input.now()
      if (silentSince !== null && now - silentSince >= idleStaleCutoffMs) {
        return null
      }
      const quietFor = now - unchangedSince
      if (quietFor >= activePollMs * 60) {
        return MAX_BACKOFF_MS
      }
      if (quietFor >= activePollMs * 10) {
        return Math.min(MAX_BACKOFF_MS, activePollMs * 5)
      }
      if (quietFor >= activePollMs * 4) {
        return Math.min(MAX_BACKOFF_MS, activePollMs * 2)
      }
    }
    return this.consecutiveFailures > 0
      ? Math.min(MAX_BACKOFF_MS, activePollMs * 2 ** (this.consecutiveFailures - 1))
      : activePollMs
  }

  private armTimer(delay: number): void {
    const nextDueAt = this.input.now() + delay
    if (this.timer !== null && this.timerDueAt <= nextDueAt) {
      return
    }
    this.clearTimer()
    this.timerDueAt = nextDueAt
    this.timer = setTimeout(() => {
      this.quiet.discount(this.input.now() - this.timerDueAt)
      this.timer = null
      this.timerDueAt = 0
      void this.runPoll()
    }, delay)
    this.timer.unref?.()
  }

  private schedule(): void {
    if (
      this.disposed ||
      this.nativeSubagentsActive ||
      !this.active ||
      !this.started ||
      this.paused
    ) {
      this.clearTimer()
      return
    }
    const shouldContinue = this.hasActiveWork() || this.input.now() < this.pendingUntil
    const delay = shouldContinue ? this.nextPollDelay() : null
    if (delay === null) {
      this.clearTimer()
      this.active = false
      if (shouldContinue && this.roster.hasActiveChildren()) {
        // Polling stopped due to stale cutoff or repeated read failures: settle active rows cleanly.
        this.roster.reconcileMissing(new Set())
      }
      return
    }
    this.armTimer(delay)
  }

  private activate(delayMs: number, windowMs: number): void {
    if (this.disposed || this.nativeSubagentsActive) {
      return
    }
    if (!this.started) {
      this.pendingActivate = true
      return
    }
    const deadline = this.input.now() + windowMs
    this.pendingUntil = delayMs === 0 ? deadline : Math.max(this.pendingUntil, deadline)
    const wasActive = this.active
    this.active = true
    if (this.paused) {
      return
    }
    if (delayMs === 0) {
      this.triggerImmediatePoll()
    } else if (!wasActive) {
      this.armTimer(delayMs)
    } else if (this.timer !== null) {
      this.schedule()
    }
  }

  private applyReadChildren(
    children: readonly HermesSubagentSnapshot[],
    seedPass: boolean
  ): { changed: boolean; needsFollowUp: boolean; presentIds: Set<string> } {
    let changed = false
    let needsFollowUp = false
    const presentIds = new Set<string>()
    for (const child of children) {
      presentIds.add(child.id)
      const skippedByWorker =
        seedPass &&
        isTerminalHermesChildState(child.state) &&
        (child.endedAt ?? child.startedAt) < this.attachedAtSec
      if (skippedByWorker && this.liveChildIds.has(child.subagentId ?? child.id)) {
        // Live completion raced with seedBeforeSec: let the next non-seed poll read its transcript.
        this.roster.settleSubagentIdRow(child)
        needsFollowUp = changed = true
        continue
      }
      if (this.roster.applySnapshot(child, skippedByWorker, seedPass)) {
        changed = true
      }
    }
    if (seedPass) {
      this.liveChildIds.clear()
    }
    return { changed, needsFollowUp, presentIds }
  }

  private async seed(): Promise<void> {
    try {
      const dbPath = await this.resolveDbPath()
      if (this.disposed || this.nativeSubagentsActive) {
        return
      }
      const result = await this.readSubagents({
        dbPath,
        parentSessionId: this.input.providerSessionId,
        messageCursors: {},
        seed: true,
        seedBeforeSec: this.attachedAtSec
      })
      if (this.disposed || this.nativeSubagentsActive || result.status === 'unreadable') {
        return
      }
      this.needsSeed = false
      if (result.status !== 'ok') {
        this.liveChildIds.clear()
        return
      }
      const { needsFollowUp } = this.applyReadChildren(result.children, true)
      if (needsFollowUp || this.roster.hasActiveChildren()) {
        this.activate(0, this.timing.pendingSpawnWindowMs)
      }
    } catch {
      // Leave needsSeed=true so a future poll retries seeding before emitting historical rows.
    }
  }

  private async runPoll(): Promise<void> {
    if (this.disposed || this.nativeSubagentsActive || !this.started || this.paused) {
      return
    }
    if (this.activePoll) {
      this.pollAgain = true
      return
    }
    this.pollAgain = false
    this.activePoll = (async () => {
      try {
        if (this.seedPromise) {
          await this.seedPromise
        }
        if (
          this.disposed ||
          this.nativeSubagentsActive ||
          this.paused ||
          !this.flushPendingEmits()
        ) {
          return
        }
        const dbPath = await this.resolveDbPath()
        if (this.disposed || this.nativeSubagentsActive || this.paused) {
          return
        }
        const seedPass = this.needsSeed
        const activeChildIds = this.roster.activeChildIds()
        const readStartedAt = this.input.now()
        const result = await this.readSubagents({
          dbPath,
          parentSessionId: this.input.providerSessionId,
          messageCursors: { ...this.roster.messageCursors },
          skipTerminalIds: this.roster.drainedTerminalIds(),
          ...(activeChildIds.length > 0 ? { activeChildIds } : {}),
          ...(seedPass ? { seed: true, seedBeforeSec: this.attachedAtSec } : {})
        }).finally(() => this.quiet.discount(this.input.now() - readStartedAt))
        if (this.disposed || this.nativeSubagentsActive) {
          return
        }
        if (result.status === 'unreadable') {
          this.consecutiveFailures += 1
          return
        }
        this.consecutiveFailures = 0
        if (seedPass) {
          this.needsSeed = false
        }
        if (result.status === 'unchanged' || result.status === 'missing') {
          if (seedPass) {
            this.liveChildIds.clear()
          }
          const settled =
            result.status === 'missing' ? this.roster.reconcileMissing(new Set()) : false
          this.quiet.observe(settled, result.children, this.input.now())
          return
        }
        const {
          changed: applied,
          needsFollowUp,
          presentIds
        } = this.applyReadChildren(result.children, seedPass)
        if (needsFollowUp) {
          this.pollAgain = true
        }
        const changed = this.roster.reconcileMissing(presentIds, result.activeTruncated) || applied
        this.quiet.observe(changed, result.children, this.input.now())
        if (
          !this.pollAgain &&
          !this.hasActiveWork() &&
          this.openDelegateCalls.size === 0 &&
          result.children.length > 0
        ) {
          this.pendingUntil = 0
        }
      } catch {
        this.consecutiveFailures += 1
      } finally {
        this.activePoll = null
        if (
          !this.disposed &&
          !this.nativeSubagentsActive &&
          !this.paused &&
          this.started &&
          this.pollAgain &&
          this.active
        ) {
          this.pollAgain = false
          queueMicrotask(() => void this.runPoll())
        } else {
          this.schedule()
        }
      }
    })()
    await this.activePoll
  }
}

export function createHermesChildSessionObserver(
  input: Parameters<AcpChildSessionObserverFactory>[0],
  options: HermesChildObserverOptions = {}
): AcpChildSessionObserver {
  return new HermesChildSessionObserver(input, options)
}

export const observeHermesChildSessions: AcpChildSessionObserverFactory = (input) =>
  createHermesChildSessionObserver(input)
