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
  HermesSubagentsQuery,
  HermesSubagentsReadResult
} from '../foreign-sqlite-readers/hermes-subagents-result'
import { HermesChildRoster, isTerminalHermesChildState } from './hermes-child-roster'
import {
  resolveDefaultHermesHomeAsync,
  resolveHermesActiveProfileHome
} from './hermes-default-home'

const ACTIVE_POLL_MS = 1_000
const INITIAL_POLL_DELAY_MS = 250
const PENDING_SPAWN_WINDOW_MS = 20_000
const POST_COMPLETE_GRACE_MS = 5_000
const MAX_BACKOFF_MS = 10_000
const IDLE_STALE_CUTOFF_MS = 60_000
const MAX_CONSECUTIVE_FAILURES = 5
const DELEGATE_TOOL_TITLE = /^delegate_task(?::|\s|$)/u

export type HermesChildObserverOptions = {
  dbPath?: string
  activePollMs?: number
  initialPollDelayMs?: number
  pendingSpawnWindowMs?: number
  postCompleteGraceMs?: number
  idleStaleCutoffMs?: number
  readSubagents?: (query: HermesSubagentsQuery) => Promise<HermesSubagentsReadResult>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDelegateToolTitle(value: unknown): boolean {
  return typeof value === 'string' && DELEGATE_TOOL_TITLE.test(value.trim())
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
  private readonly providerSessionId: string
  private readonly emit: (method: string, params: unknown) => void
  private readonly now: () => number
  private readonly isParentTurnOpen?: () => boolean
  private readonly readSubagents: (
    query: HermesSubagentsQuery
  ) => Promise<HermesSubagentsReadResult>
  private readonly activePollMs: number
  private readonly initialPollDelayMs: number
  private readonly pendingSpawnWindowMs: number
  private readonly postCompleteGraceMs: number
  private readonly idleStaleCutoffMs: number
  private readonly env: Readonly<Record<string, string>>
  private readonly explicitDbPath?: string
  private readonly attachedAtSec: number
  private readonly roster: HermesChildRoster
  private readonly openDelegateCalls = new Set<string>()
  private readonly pendingEmits: Record<string, unknown>[] = []
  private pendingEmitIndex = 0
  private dbPathPromise: Promise<string> | null = null
  private seedPromise: Promise<void> | null = null

  private disposed = false
  private nativeSubagentsActive = false
  private started: boolean
  private needsSeed: boolean
  private liveDelegateSeen = false
  private paused = false
  private active = false
  private pendingActivate = false
  private pollAgain = false
  private pendingUntil = 0
  private consecutiveFailures = 0
  private unchangedSince: number | null = null
  private activePoll: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerDueAt = 0

  constructor(
    input: Parameters<AcpChildSessionObserverFactory>[0],
    options: HermesChildObserverOptions = {}
  ) {
    this.providerSessionId = input.providerSessionId
    this.emit = input.emit
    this.now = input.now
    this.isParentTurnOpen = input.isParentTurnOpen
    this.started = input.deferred !== true
    // Only reopened/attached chats can have pre-existing subagents; brand-new chats stay completely idle.
    this.needsSeed = input.deferred === true
    this.readSubagents = options.readSubagents ?? readHermesSubagentsLazy
    this.activePollMs = options.activePollMs ?? ACTIVE_POLL_MS
    this.initialPollDelayMs = options.initialPollDelayMs ?? INITIAL_POLL_DELAY_MS
    this.pendingSpawnWindowMs = options.pendingSpawnWindowMs ?? PENDING_SPAWN_WINDOW_MS
    this.postCompleteGraceMs = options.postCompleteGraceMs ?? POST_COMPLETE_GRACE_MS
    this.idleStaleCutoffMs = options.idleStaleCutoffMs ?? IDLE_STALE_CUTOFF_MS
    this.env = input.launch.env
    this.explicitDbPath = options.dbPath
    this.attachedAtSec = Math.floor(this.now() / 1000)
    this.roster = new HermesChildRoster(this.providerSessionId, (payload) => this.enqueue(payload))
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
    this.liveDelegateSeen = true
    this.consecutiveFailures = 0
    this.unchangedSince = null
    const status = typeof update.status === 'string' ? update.status : undefined
    const terminal = status === 'completed' || status === 'failed'
    if (toolCallId) {
      if (terminal) {
        this.openDelegateCalls.delete(toolCallId)
      } else {
        this.openDelegateCalls.add(toolCallId)
      }
    }
    if (terminal) {
      this.activate(0, this.postCompleteGraceMs)
    } else {
      this.activate(this.initialPollDelayMs, this.pendingSpawnWindowMs)
    }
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
      this.activate(0, this.pendingSpawnWindowMs)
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
    if (!this.started) {
      return
    }
    this.flushPendingEmits()
    if (this.pendingActivate) {
      this.pendingActivate = false
      this.activate(0, this.pendingSpawnWindowMs)
    } else if (this.active) {
      if (this.activePoll) {
        this.pollAgain = true
      } else {
        this.clearTimer()
        void this.runPoll()
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.paused = this.active = this.pendingActivate = this.pollAgain = false
    this.clearTimer()
    this.roster.clear()
    this.openDelegateCalls.clear()
    this.pendingEmits.length = 0
    this.pendingEmitIndex = 0
  }

  private resolveDbPath(): Promise<string> {
    this.dbPathPromise ??= this.explicitDbPath
      ? Promise.resolve(this.explicitDbPath)
      : resolveHermesDbPathAsync(this.env)
    return this.dbPathPromise
  }

  private muteForNativeSubagents(): void {
    this.nativeSubagentsActive = true
    this.active = this.pendingActivate = this.pollAgain = false
    this.clearTimer()
    this.pendingEmits.length = 0
    this.pendingEmitIndex = 0
    this.openDelegateCalls.clear()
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
      this.emit(HERMES_CHILD_UPDATE_METHOD, next)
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
    this.emit(HERMES_CHILD_UPDATE_METHOD, payload)
  }

  private hasActiveWork(): boolean {
    if (this.isParentTurnOpen?.() === false && this.openDelegateCalls.size > 0) {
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
    const parentClosed = this.isParentTurnOpen?.() === false
    if (parentClosed && this.unchangedSince !== null) {
      const quietFor = this.now() - this.unchangedSince
      if (quietFor >= this.idleStaleCutoffMs) {
        return null
      }
      if (quietFor >= this.activePollMs * 10) {
        return Math.min(MAX_BACKOFF_MS, this.activePollMs * 5)
      }
      if (quietFor >= this.activePollMs * 4) {
        return Math.min(MAX_BACKOFF_MS, this.activePollMs * 2)
      }
    }
    if (this.consecutiveFailures > 0) {
      return Math.min(MAX_BACKOFF_MS, this.activePollMs * 2 ** (this.consecutiveFailures - 1))
    }
    return this.activePollMs
  }

  private armTimer(delay: number): void {
    const nextDueAt = this.now() + delay
    if (this.timer !== null && this.timerDueAt <= nextDueAt) {
      return
    }
    this.clearTimer()
    this.timerDueAt = nextDueAt
    this.timer = setTimeout(() => {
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
    const shouldContinue = this.hasActiveWork() || this.now() < this.pendingUntil
    const delay = shouldContinue ? this.nextPollDelay() : null
    if (delay === null) {
      this.clearTimer()
      this.active = false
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
    const deadline = this.now() + windowMs
    this.pendingUntil = delayMs === 0 ? deadline : Math.max(this.pendingUntil, deadline)
    const wasActive = this.active
    this.active = true
    if (this.paused) {
      return
    }
    if (delayMs === 0) {
      if (this.activePoll) {
        this.pollAgain = true
      } else {
        this.clearTimer()
        void this.runPoll()
      }
    } else if (!wasActive && delayMs > 0) {
      this.armTimer(delayMs)
    } else if (!wasActive) {
      void this.runPoll()
    } else if (this.timer !== null) {
      this.schedule()
    }
  }

  private async seed(): Promise<void> {
    try {
      const dbPath = await this.resolveDbPath()
      if (this.disposed || this.nativeSubagentsActive) {
        return
      }
      const result = await this.readSubagents({
        dbPath,
        parentSessionId: this.providerSessionId,
        messageCursors: {},
        seed: true,
        seedBeforeSec: this.attachedAtSec
      })
      if (this.disposed || this.nativeSubagentsActive) {
        return
      }
      if (result.status === 'unreadable') {
        return
      }
      this.needsSeed = false
      if (result.status !== 'ok') {
        return
      }
      let hasRunning = false
      for (const child of result.children) {
        const isHistorical = !this.liveDelegateSeen && child.startedAt < this.attachedAtSec
        this.roster.applySnapshot(child, isHistorical)
        if (!isTerminalHermesChildState(child.state)) {
          hasRunning = true
        }
      }
      if (hasRunning) {
        this.activate(0, this.pendingSpawnWindowMs)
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
        const seedPass = this.needsSeed && !this.liveDelegateSeen
        const result = await this.readSubagents({
          dbPath,
          parentSessionId: this.providerSessionId,
          messageCursors: { ...this.roster.messageCursors },
          skipTerminalIds: this.roster.drainedTerminalIds(),
          ...(seedPass ? { seed: true, seedBeforeSec: this.attachedAtSec } : {})
        })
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
        if (result.status === 'unchanged') {
          this.unchangedSince ??= this.now()
          return
        }
        if (result.status === 'missing') {
          const settled = this.roster.reconcileMissing(new Set())
          this.unchangedSince = settled ? null : (this.unchangedSince ?? this.now())
          return
        }
        let changed = false
        const presentIds = new Set<string>()
        for (const child of result.children) {
          presentIds.add(child.id)
          const isHistorical = seedPass && child.startedAt < this.attachedAtSec
          if (this.roster.applySnapshot(child, isHistorical)) {
            changed = true
          }
        }
        if (this.roster.reconcileMissing(presentIds)) {
          changed = true
        }
        this.unchangedSince = changed ? null : (this.unchangedSince ?? this.now())
        // If all tracked children are already terminal & drained after delegate_task finished, stop early.
        if (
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
