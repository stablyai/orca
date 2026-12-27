// Observe Hermes's local state.db for delegated subagents (delegate_task) when the running
// Hermes ACP server does not yet emit native ACP `subagent_update` events.

import { join } from 'node:path'
import { HERMES_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/hermes-child-sessions'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-observers'
import type {
  HermesSubagentsQuery,
  HermesSubagentsReadResult
} from '../foreign-sqlite-readers/hermes-subagents-result'
import { readHermesSubagentsFromWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { HermesChildRoster, isTerminalHermesChildState } from './hermes-child-roster'
import { getHermesHome, resolveHermesActiveProfileHome } from './hermes-default-home'

const ACTIVE_POLL_MS = 1_000
const INITIAL_POLL_DELAY_MS = 250
const PENDING_SPAWN_WINDOW_MS = 20_000
const POST_COMPLETE_GRACE_MS = 5_000
const DELEGATE_TOOL_TITLE = /^delegate_task(?::|\s|$)/u

export type HermesChildObserverOptions = {
  dbPath?: string
  activePollMs?: number
  initialPollDelayMs?: number
  pendingSpawnWindowMs?: number
  postCompleteGraceMs?: number
  readSubagents?: (query: HermesSubagentsQuery) => Promise<HermesSubagentsReadResult>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDelegateToolTitle(value: unknown): boolean {
  return typeof value === 'string' && DELEGATE_TOOL_TITLE.test(value.trim())
}

class HermesChildSessionObserver implements AcpChildSessionObserver {
  private readonly providerSessionId: string
  private readonly emit: (method: string, params: unknown) => void
  private readonly now: () => number
  private readonly readSubagents: (
    query: HermesSubagentsQuery
  ) => Promise<HermesSubagentsReadResult>
  private readonly activePollMs: number
  private readonly initialPollDelayMs: number
  private readonly pendingSpawnWindowMs: number
  private readonly postCompleteGraceMs: number
  private readonly dbPathPromise: Promise<string>
  private readonly roster: HermesChildRoster
  private readonly openDelegateCalls = new Set<string>()
  private readonly pendingEmits: Record<string, unknown>[] = []
  private readonly seedPromise: Promise<void>

  private disposed = false
  private nativeSubagentsActive = false
  private started: boolean
  private paused = false
  private active = false
  private pendingActivate = false
  private pollAgain = false
  private pendingUntil = 0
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
    this.started = input.deferred !== true
    this.readSubagents = options.readSubagents ?? readHermesSubagentsFromWorker
    this.activePollMs = options.activePollMs ?? ACTIVE_POLL_MS
    this.initialPollDelayMs = options.initialPollDelayMs ?? INITIAL_POLL_DELAY_MS
    this.pendingSpawnWindowMs = options.pendingSpawnWindowMs ?? PENDING_SPAWN_WINDOW_MS
    this.postCompleteGraceMs = options.postCompleteGraceMs ?? POST_COMPLETE_GRACE_MS
    this.dbPathPromise = options.dbPath
      ? Promise.resolve(options.dbPath)
      : resolveHermesActiveProfileHome(getHermesHome(input.launch.env)).then((home) =>
          join(home, 'state.db')
        )
    this.roster = new HermesChildRoster(this.providerSessionId, (payload) => this.enqueue(payload))
    this.seedPromise = this.seed()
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
      this.pendingUntil = Math.max(this.pendingUntil, this.now() + this.postCompleteGraceMs)
      this.activate(0)
    } else {
      this.activate(this.initialPollDelayMs)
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
      this.activate(0)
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
      this.activate(0)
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
  }

  private muteForNativeSubagents(): void {
    this.nativeSubagentsActive = true
    this.active = this.pendingActivate = this.pollAgain = false
    this.clearTimer()
    this.pendingEmits.length = 0
    this.openDelegateCalls.clear()
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerDueAt = 0
    }
  }

  private flushPendingEmits(): boolean {
    if (this.disposed || this.nativeSubagentsActive || !this.started || this.paused) {
      return false
    }
    while (this.pendingEmits.length > 0) {
      if (this.disposed || this.nativeSubagentsActive || this.paused) {
        return false
      }
      this.emit(HERMES_CHILD_UPDATE_METHOD, this.pendingEmits.shift()!)
    }
    return true
  }

  private enqueue(payload: Record<string, unknown>): void {
    if (this.disposed || this.nativeSubagentsActive) {
      return
    }
    if (!this.started || this.paused || this.pendingEmits.length > 0) {
      this.pendingEmits.push(payload)
      return
    }
    this.emit(HERMES_CHILD_UPDATE_METHOD, payload)
  }

  private hasActiveWork(): boolean {
    return (
      this.openDelegateCalls.size > 0 ||
      this.pendingEmits.length > 0 ||
      this.roster.hasActiveChildren()
    )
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
    if (this.hasActiveWork() || this.now() < this.pendingUntil) {
      this.armTimer(this.activePollMs)
      return
    }
    this.clearTimer()
    this.active = false
  }

  private activate(delayMs?: number): void {
    if (this.disposed || this.nativeSubagentsActive) {
      return
    }
    if (!this.started) {
      this.pendingActivate = true
      return
    }
    this.pendingUntil = Math.max(this.pendingUntil, this.now() + this.pendingSpawnWindowMs)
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
    } else if (!wasActive && delayMs !== undefined && delayMs > 0) {
      this.armTimer(delayMs)
    } else if (!wasActive) {
      void this.runPoll()
    } else if (this.timer !== null) {
      this.schedule()
    }
  }

  private async seed(): Promise<void> {
    try {
      const dbPath = await this.dbPathPromise
      if (this.disposed || this.nativeSubagentsActive) {
        return
      }
      const result = await this.readSubagents({
        dbPath,
        parentSessionId: this.providerSessionId,
        messageCursors: {},
        seed: true
      })
      if (this.disposed || this.nativeSubagentsActive || result.status !== 'ok') {
        return
      }
      let hasRunning = false
      for (const child of result.children) {
        this.roster.applySnapshot(child, true)
        if (!isTerminalHermesChildState(child.state)) {
          hasRunning = true
        }
      }
      if (hasRunning) {
        this.activate(0)
      }
    } catch {
      // Missing or unreadable state.db on seed stays dormant until delegate_task fires.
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
        await this.seedPromise
        if (
          this.disposed ||
          this.nativeSubagentsActive ||
          this.paused ||
          !this.flushPendingEmits()
        ) {
          return
        }
        const dbPath = await this.dbPathPromise
        if (this.disposed || this.nativeSubagentsActive || this.paused) {
          return
        }
        const result = await this.readSubagents({
          dbPath,
          parentSessionId: this.providerSessionId,
          messageCursors: { ...this.roster.messageCursors }
        })
        if (!this.disposed && !this.nativeSubagentsActive && result.status === 'ok') {
          for (const child of result.children) {
            this.roster.applySnapshot(child, false)
          }
        }
      } catch {
        // Retry on the next scheduled tick.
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
