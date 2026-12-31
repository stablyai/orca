import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { DSH_JOB_SETTLED_METHOD, isDshShellToolName } from '#shared/dsh-background-job-state'
import { parseDshCompletionNoticeText } from '#shared/dsh-background-jobs'
import { isRecord } from '#shared/validation/record'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-observers'
import { resolveDshHomeForEnv } from './dsh-configured-model'
import { decodeDshTranscriptEvent } from './dsh-session-transcript'
import { findDshCanonicalSessionLog } from './dsh-transcript-import'

const DEFAULT_POLL_MS = 1_000
const IDLE_QUIET_MS = 20_000
const MAX_READ_BYTES = 256 * 1024
const MAX_PENDING_EMITS = 256

type DshBackgroundJobObserverOptions = {
  pollMs?: number
  quietMs?: number
  resolveLogPath?: () => Promise<string | null>
}

type ObserverCursor = {
  offset: number
  remainder: string
  decoder: StringDecoder
}

type PendingEmit = {
  method: string
  params: unknown
}

function createPendingEmitQueue(emit: (method: string, params: unknown) => void) {
  const queue: PendingEmit[] = []
  return {
    push(event: PendingEmit): void {
      if (queue.length >= MAX_PENDING_EMITS) {
        queue.shift()
      }
      queue.push(event)
    },
    flush(canEmit: () => boolean): boolean {
      let flushed = false
      while (canEmit() && queue.length > 0) {
        const next = queue.shift()
        if (next) {
          emit(next.method, next.params)
          flushed = true
        }
      }
      return flushed
    },
    clear(): void {
      queue.length = 0
    }
  }
}

function seedReopenLogOffset(
  resolveLogPath: () => Promise<string | null>,
  onSeeded: (path: string, size: number) => void,
  canSeed: () => boolean
): void {
  void resolveLogPath()
    .then(async (path) => {
      if (!path || path.endsWith('.zstd') || !canSeed()) {
        return
      }
      const info = await stat(path).catch(() => null)
      if (info?.isFile() && canSeed()) {
        onSeeded(path, info.size)
      }
    })
    .catch(() => undefined)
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

function decodeObservedDshEvent(line: string, now: () => number): PendingEmit | null {
  const decoded = decodeDshTranscriptEvent(line, 'dsh-job-observer')
  if (!decoded) {
    return null
  }
  if (decoded.kind === 'job-settled') {
    return {
      method: DSH_JOB_SETTLED_METHOD,
      params: {
        jobId: decoded.jobId,
        ...(decoded.jobKind ? { kind: decoded.jobKind } : {}),
        ...(decoded.label ? { label: decoded.label } : {}),
        status: decoded.status,
        ...(decoded.detail ? { detail: decoded.detail } : {}),
        ...(decoded.startedAt === null ? {} : { startedAt: decoded.startedAt }),
        ...(decoded.finishedAt === null ? {} : { finishedAt: decoded.finishedAt }),
        knownOnly: true
      }
    }
  }
  if (decoded.kind === 'job-notice') {
    const noticed = parseDshCompletionNoticeText(decoded.text, decoded.timestamp ?? now())
    if (!noticed) {
      return null
    }
    return {
      method: DSH_JOB_SETTLED_METHOD,
      params: {
        jobId: noticed.taskId,
        ...(noticed.kind ? { kind: noticed.kind } : {}),
        ...(noticed.fallbackLabel ? { label: noticed.fallbackLabel } : {}),
        status:
          noticed.state === 'idle'
            ? 'killed'
            : noticed.state === 'blocked'
              ? 'failed'
              : noticed.state === 'done'
                ? 'completed'
                : 'running',
        ...(noticed.summary ? { summary: noticed.summary } : {}),
        ...(noticed.error ? { error: noticed.error } : {}),
        ...(noticed.outputFile ? { outputFile: noticed.outputFile } : {}),
        ...(noticed.settledAt === undefined ? {} : { finishedAt: noticed.settledAt }),
        knownOnly: true
      }
    }
  }
  return null
}

async function readObservedLogDelta(
  filePath: string,
  size: number,
  cursor: ObserverCursor,
  isSuspended: () => boolean,
  isDisposed: () => boolean,
  onLine: (line: string) => boolean
): Promise<boolean> {
  if (isSuspended()) {
    return false
  }
  if (size <= cursor.offset) {
    if (size < cursor.offset) {
      cursor.offset = 0
      cursor.remainder = ''
      cursor.decoder = new StringDecoder('utf8')
    }
    return false
  }
  const handle = await open(filePath, 'r')
  let emitted = false
  let position = cursor.offset
  try {
    while (position < size && !isSuspended()) {
      const chunkLen = Math.min(MAX_READ_BYTES, size - position)
      const buffer = Buffer.allocUnsafe(chunkLen)
      const { bytesRead } = await handle.read(buffer, 0, chunkLen, position)
      if (bytesRead <= 0) {
        break
      }
      position += bytesRead
      if (isDisposed()) {
        break
      }
      const text = cursor.remainder + cursor.decoder.write(buffer.subarray(0, bytesRead))
      const lines = text.split('\n')
      cursor.remainder = lines.pop() ?? ''
      for (const line of lines) {
        if (isDisposed()) {
          break
        }
        const trimmed = line.trim()
        if (trimmed && onLine(trimmed)) {
          emitted = true
        }
      }
    }
  } finally {
    cursor.offset = position
    await handle.close().catch(() => undefined)
  }
  return emitted
}

function isRelevantObserverUpdate(update: unknown): boolean {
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

/**
 * Tails DSH's canonical `session*.jsonl` ONLY while background jobs are active so completion
 * records (`job/settled` and `tool-jobs` inline completion notices) settle background task cards
 * even when DSH ACP does not forward those session events over `session/update`.
 */
export function createDshBackgroundJobObserver(
  input: Parameters<AcpChildSessionObserverFactory>[0],
  options: DshBackgroundJobObserverOptions = {}
): AcpChildSessionObserver {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const quietMs = options.quietMs ?? IDLE_QUIET_MS
  const resolveLogPath = options.resolveLogPath ?? createDefaultDshLogResolver(input)

  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let active = false
  let hasLiveCommands = false
  let pendingActivate = false
  let logPath: string | null = null
  const cursor: ObserverCursor = { offset: 0, remainder: '', decoder: new StringDecoder('utf8') }
  const pendingEmits = createPendingEmitQueue(input.emit)
  let initializedOffset = false
  let lastProgressAt = 0
  let inFlight: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const canEmitNow = (): boolean => !disposed && !paused && started

  const deliverLine = (line: string): boolean => {
    const event = decodeObservedDshEvent(line, input.now)
    if (!event || disposed) {
      return false
    }
    if (!canEmitNow()) {
      pendingEmits.push(event)
      return true
    }
    input.emit(event.method, event.params)
    return true
  }

  const schedule = (delayMs = pollMs): void => {
    if (disposed || paused || !started || (!active && !hasLiveCommands) || timer !== undefined) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      void poll()
    }, delayMs)
    timer.unref?.()
  }

  const poll = async (): Promise<void> => {
    if (disposed || paused || !started || (!active && !hasLiveCommands) || inFlight) {
      return
    }
    const run = (async () => {
      const path = logPath ?? (await resolveLogPath().catch(() => null))
      if (disposed || paused) {
        return
      }
      if (!path || path.endsWith('.zstd')) {
        if (!hasLiveCommands && input.now() - lastProgressAt >= quietMs) {
          active = false
        }
        return
      }
      logPath = path
      const info = await stat(path).catch(() => null)
      if (disposed || paused || !info || !info.isFile()) {
        return
      }
      if (!initializedOffset) {
        initializedOffset = true
        if (input.reopening) {
          cursor.offset = info.size
          return
        }
      }
      const emitted = await readObservedLogDelta(
        path,
        info.size,
        cursor,
        () => disposed || paused,
        () => disposed,
        deliverLine
      ).catch(() => false)
      if (emitted) {
        lastProgressAt = input.now()
      } else if (
        !hasLiveCommands &&
        input.now() - lastProgressAt >= quietMs &&
        input.isParentTurnOpen?.() !== true
      ) {
        active = false
      }
    })()
    inFlight = run
    try {
      await run
    } finally {
      if (inFlight === run) {
        inFlight = null
      }
      if ((active || hasLiveCommands) && !disposed && !paused && started) {
        schedule(pollMs)
      }
    }
  }

  const activate = (): void => {
    if (disposed) {
      return
    }
    lastProgressAt = input.now()
    if (!started) {
      pendingActivate = true
      return
    }
    active = true
    if (!paused) {
      schedule(0)
    }
  }

  if (input.reopening) {
    // Seed EOF offset once so reopened chats observe only new post-reopen job settlements.
    seedReopenLogOffset(
      resolveLogPath,
      (path, size) => {
        logPath = path
        cursor.offset = size
        initializedOffset = true
      },
      () => !disposed && !initializedOffset
    )
  }

  return {
    observeBackgroundCommands(live: boolean): void {
      if (disposed) {
        return
      }
      hasLiveCommands = live
      if (live) {
        activate()
      } else {
        lastProgressAt = input.now()
      }
    },
    observeUpdate(update: unknown): void {
      if (!disposed && isRelevantObserverUpdate(update)) {
        activate()
      }
    },
    start(): void {
      if (disposed || started) {
        return
      }
      started = true
      pendingEmits.flush(canEmitNow)
      if (pendingActivate || hasLiveCommands) {
        pendingActivate = false
        activate()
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
      pendingEmits.flush(canEmitNow)
      if (active || hasLiveCommands) {
        active = true
        schedule(0)
      }
    },
    dispose(): void {
      disposed = true
      active = false
      hasLiveCommands = false
      pendingEmits.clear()
      cursor.remainder = ''
      cursor.decoder.end()
      clearTimer()
    }
  }
}

export const observeDshBackgroundJobs: AcpChildSessionObserverFactory = (input) =>
  createDshBackgroundJobObserver(input)
