import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDshShellToolName } from '#shared/dsh-background-job-state'
import { isRecord } from '#shared/validation/record'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-observers'
import { resolveDshHomeForEnv } from './dsh-configured-model'
import { dshBridgeEventsPath } from './dsh-job-kill-bridge'
import {
  createByteLineCursor,
  decodeObservedDshSessionEvent,
  pollDshBridgeEventsFile,
  readByteLinesRange,
  seedReopenBridgeOffset,
  seedReopenLogOffset,
  type ByteLineCursor
} from './dsh-observer-file-reader'
import { findDshCanonicalSessionLog } from './dsh-transcript-import'

const DEFAULT_POLL_MS = 1_000
const IDLE_QUIET_MS = 20_000

type DshBackgroundJobObserverOptions = {
  pollMs?: number
  quietMs?: number
  resolveLogPath?: () => Promise<string | null>
  resolveBridgeEventsPath?: () => string | null
}

function isJobControlTitle(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const lower = value.trim().toLowerCase()
  return lower === 'job_output' || lower === 'job_list' || lower === 'job_kill'
}

function isBackgroundShellUpdate(update: Record<string, unknown>): boolean {
  const title = update.title ?? update.name
  if (typeof title === 'string' && isDshShellToolName(title)) {
    const input = update.rawInput
    if (isRecord(input) && (input.run_in_background === true || input.runInBackground === true)) {
      return true
    }
  }
  return isRecord(update.rawOutput) && update.rawOutput.kind === 'promoted'
}

function isRelevantSessionLogTrigger(update: unknown): boolean {
  if (!isRecord(update)) {
    return false
  }
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
    return false
  }
  return (
    isJobControlTitle(update.title) ||
    isJobControlTitle(update.name) ||
    isBackgroundShellUpdate(update)
  )
}

function isBridgeEventsTrigger(update: unknown): boolean {
  if (!isRecord(update)) {
    return false
  }
  if (update.sessionUpdate === 'tool_call') {
    const title = update.title ?? update.name
    return typeof title === 'string' && isDshShellToolName(title)
  }
  return update.sessionUpdate === 'tool_call_update' && update.status === 'completed'
}

function createDefaultDshLogResolver(
  input: Parameters<AcpChildSessionObserverFactory>[0]
): () => Promise<string | null> {
  const launchCwd =
    'cwd' in input.launch && typeof input.launch.cwd === 'string' ? input.launch.cwd : undefined
  const store = join(resolveDshHomeForEnv(input.launch.env), 'sessions')
  return () =>
    findDshCanonicalSessionLog({
      providerSessionId: input.providerSessionId,
      store,
      workspaceCwd: launchCwd
    })
}

type ObserverPollState = {
  active: boolean
  hasLiveCommands: boolean
  logPath: string | null
  cursor: ByteLineCursor
  reconcileCursor: ByteLineCursor
  bridgeCursor: ByteLineCursor
  reconciledCarriedIds: Set<string>
  initializedOffset: boolean
  initializedBridgeOffset: boolean
  reopenEofSize: number
  lastProgressAt: number
}

async function reconcileDshCarriedBeforeEof(params: {
  path: string
  reopening: boolean
  state: ObserverPollState
  carriedBackgroundTaskIds?: () => readonly string[]
  isSuspended: () => boolean
  now: () => number
  emit: (method: string, payload: unknown) => void
}): Promise<boolean> {
  const { path, reopening, state, carriedBackgroundTaskIds, isSuspended, now, emit } = params
  if (!reopening || state.reopenEofSize <= 0 || isSuspended()) {
    return false
  }
  const pendingIds = (carriedBackgroundTaskIds?.() ?? []).filter(
    (id) => !state.reconciledCarriedIds.has(id)
  )
  if (pendingIds.length === 0) {
    return false
  }
  const allowed = new Set(pendingIds)
  const result = await readByteLinesRange({
    filePath: path,
    endOffset: state.reopenEofSize,
    cursor: state.reconcileCursor,
    isSuspended,
    onLine: (line) => {
      const event = decodeObservedDshSessionEvent(line, now, (id) => allowed.has(id))
      if (!event || isSuspended()) {
        return false
      }
      emit(event.method, event.params)
      return true
    }
  }).catch(() => ({ emitted: false, reachedEnd: false }))
  if (result.reachedEnd) {
    for (const id of pendingIds) {
      state.reconciledCarriedIds.add(id)
    }
    state.reconcileCursor.offset = 0
    state.reconcileCursor.skippingOversizedLine = false
  }
  return result.emitted
}

async function pollDshSessionLogOnce(params: {
  input: Parameters<AcpChildSessionObserverFactory>[0]
  state: ObserverPollState
  quietMs: number
  resolveLogPath: () => Promise<string | null>
  isSuspended: () => boolean
  pollBridgeEvents: () => Promise<boolean>
}): Promise<void> {
  const { input, state, quietMs, resolveLogPath, isSuspended, pollBridgeEvents } = params
  const bridgeEmitted = await pollBridgeEvents()
  if (isSuspended()) {
    return
  }
  const path = state.logPath ?? (await resolveLogPath().catch(() => null))
  if (isSuspended()) {
    return
  }
  if (!path || path.endsWith('.zstd')) {
    if (!state.hasLiveCommands && input.now() - state.lastProgressAt >= quietMs) {
      state.active = false
    }
    return
  }
  state.logPath = path
  const info = await stat(path).catch(() => null)
  if (isSuspended() || !info || !info.isFile()) {
    return
  }
  if (!state.initializedOffset) {
    state.initializedOffset = true
    if (input.reopening) {
      state.reopenEofSize = info.size
      state.cursor.offset = info.size
    }
  }
  const reconciled = await reconcileDshCarriedBeforeEof({
    path,
    reopening: input.reopening === true,
    state,
    carriedBackgroundTaskIds: input.carriedBackgroundTaskIds,
    isSuspended,
    now: input.now,
    emit: input.emit
  })
  if (isSuspended()) {
    return
  }
  const delta = await readByteLinesRange({
    filePath: path,
    endOffset: info.size,
    cursor: state.cursor,
    isSuspended,
    onLine: (line) => {
      const event = decodeObservedDshSessionEvent(line, input.now)
      if (!event || isSuspended()) {
        return false
      }
      input.emit(event.method, event.params)
      return true
    }
  }).catch(() => ({ emitted: false, reachedEnd: false }))
  if (bridgeEmitted || reconciled || delta.emitted) {
    state.lastProgressAt = input.now()
  } else if (
    !state.hasLiveCommands &&
    input.now() - state.lastProgressAt >= quietMs &&
    input.isParentTurnOpen?.() !== true
  ) {
    state.active = false
  }
}

function createInitialObserverPollState(reopening: boolean): ObserverPollState {
  return {
    active: false,
    hasLiveCommands: false,
    logPath: null,
    cursor: createByteLineCursor(),
    reconcileCursor: createByteLineCursor(),
    bridgeCursor: createByteLineCursor(),
    reconciledCarriedIds: new Set<string>(),
    initializedOffset: false,
    initializedBridgeOffset: !reopening,
    reopenEofSize: 0,
    lastProgressAt: 0
  }
}

function seedReopenOffsets(params: {
  resolveLogPath: () => Promise<string | null>
  bridgeEventsPath: string | null
  state: ObserverPollState
  isDisposed: () => boolean
}): void {
  const { resolveLogPath, bridgeEventsPath, state, isDisposed } = params
  // Seed EOF offset once so reopened chats reconcile carried jobs before EOF and tail new lines after EOF.
  seedReopenLogOffset(
    resolveLogPath,
    (path, size) => {
      state.logPath = path
      state.reopenEofSize = size
      state.cursor.offset = size
      state.initializedOffset = true
    },
    () => !isDisposed() && !state.initializedOffset
  )
  seedReopenBridgeOffset(
    bridgeEventsPath,
    (size) => {
      state.bridgeCursor.offset = size
      state.initializedBridgeOffset = true
    },
    () => !isDisposed() && !state.initializedBridgeOffset
  )
}

/**
 * Tails DSH's canonical `session*.jsonl` while background jobs are active and reads structured
 * producer-origin `detached` events from the launch bridge so timeout-promoted jobs and live
 * settlements update native background task cards without spoofing command stdout.
 */
export function createDshBackgroundJobObserver(
  input: Parameters<AcpChildSessionObserverFactory>[0],
  options: DshBackgroundJobObserverOptions = {}
): AcpChildSessionObserver {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const quietMs = options.quietMs ?? IDLE_QUIET_MS
  const resolveLogPath = options.resolveLogPath ?? createDefaultDshLogResolver(input)
  const bridgeEventsPath =
    options.resolveBridgeEventsPath !== undefined
      ? options.resolveBridgeEventsPath()
      : input.launch.backgroundTaskStop?.bridgeDir
        ? dshBridgeEventsPath(input.launch.backgroundTaskStop.bridgeDir)
        : null

  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let pendingActivate = false
  let pendingBridgeCheck = false
  let inFlight: Promise<void> | null = null
  let bridgeInFlight: Promise<void> | null = null
  let bridgeDirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const state = createInitialObserverPollState(input.reopening === true)

  const isSuspended = (): boolean => disposed || paused || !started

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const schedule = (delayMs = pollMs): void => {
    if (isSuspended() || (!state.active && !state.hasLiveCommands) || timer !== undefined) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      void poll()
    }, delayMs)
    timer.unref?.()
  }

  const activate = (): void => {
    if (disposed) {
      return
    }
    state.lastProgressAt = input.now()
    if (!started) {
      pendingActivate = true
      return
    }
    state.active = true
    if (!paused) {
      schedule(0)
    }
  }

  const pollBridgeEvents = async (): Promise<boolean> => {
    if (!bridgeEventsPath || isSuspended()) {
      return false
    }
    if (bridgeInFlight) {
      bridgeDirty = true
      return false
    }
    let emitted = false
    const run = (async () => {
      do {
        bridgeDirty = false
        const changed = await pollDshBridgeEventsFile({
          eventsPath: bridgeEventsPath,
          providerSessionId: input.providerSessionId,
          bridgeCursor: state.bridgeCursor,
          initializedBridgeOffset: state.initializedBridgeOffset,
          onInitializedOffset: (size) => {
            state.initializedBridgeOffset = true
            state.bridgeCursor.offset = size
          },
          isSuspended,
          emit: input.emit,
          onEmitted: activate
        })
        if (changed) {
          emitted = true
        }
      } while (bridgeDirty && !isSuspended())
    })()
    bridgeInFlight = run
    try {
      await run
    } finally {
      if (bridgeInFlight === run) {
        bridgeInFlight = null
      }
    }
    return emitted
  }

  const poll = async (): Promise<void> => {
    if (isSuspended() || (!state.active && !state.hasLiveCommands) || inFlight) {
      return
    }
    const run = pollDshSessionLogOnce({
      input,
      state,
      quietMs,
      resolveLogPath,
      isSuspended,
      pollBridgeEvents
    })
    inFlight = run
    try {
      await run
    } finally {
      if (inFlight === run) {
        inFlight = null
      }
      if ((state.active || state.hasLiveCommands) && !isSuspended()) {
        schedule(pollMs)
      }
    }
  }

  if (input.reopening) {
    seedReopenOffsets({
      resolveLogPath,
      bridgeEventsPath,
      state,
      isDisposed: () => disposed
    })
  }

  return {
    observeBackgroundCommands(live: boolean): void {
      if (disposed) {
        return
      }
      state.hasLiveCommands = live
      if (live) {
        activate()
      } else {
        state.lastProgressAt = input.now()
      }
    },
    observeUpdate(update: unknown): void {
      if (disposed) {
        return
      }
      if (isRelevantSessionLogTrigger(update)) {
        activate()
      } else if (bridgeEventsPath && isBridgeEventsTrigger(update)) {
        if (!started || paused) {
          pendingBridgeCheck = true
        } else {
          void pollBridgeEvents()
        }
      }
    },
    start(): void {
      if (disposed || started) {
        return
      }
      started = true
      if (pendingActivate || state.hasLiveCommands) {
        pendingActivate = false
        activate()
      }
      if (pendingBridgeCheck && !paused) {
        pendingBridgeCheck = false
        void pollBridgeEvents()
      }
    },
    pause(): void {
      paused = true
      clearTimer()
    },
    resume(): void {
      if (disposed || !paused) {
        return
      }
      paused = false
      if (!started) {
        return
      }
      if (pendingBridgeCheck) {
        pendingBridgeCheck = false
        void pollBridgeEvents()
      }
      if (state.active || state.hasLiveCommands) {
        state.active = true
        schedule(0)
      }
    },
    dispose(): void {
      disposed = true
      state.active = false
      state.hasLiveCommands = false
      clearTimer()
    }
  }
}

export const observeDshBackgroundJobs: AcpChildSessionObserverFactory = (input) =>
  createDshBackgroundJobObserver(input)
