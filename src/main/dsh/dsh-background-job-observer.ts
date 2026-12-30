import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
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

type DshBackgroundJobObserverOptions = {
  pollMs?: number
  quietMs?: number
  resolveLogPath?: () => Promise<string | null>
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
  if (Array.isArray(update.content)) {
    for (const entry of update.content) {
      if (
        isRecord(entry) &&
        entry.type === 'content' &&
        isRecord(entry.content) &&
        entry.content.type === 'text' &&
        typeof entry.content.text === 'string' &&
        /started background job |moved to background job /i.test(entry.content.text)
      ) {
        return true
      }
    }
  }
  return false
}

type ObserverCursor = {
  offset: number
  remainder: string
}

function emitObservedDshLine(
  line: string,
  emit: Parameters<AcpChildSessionObserverFactory>[0]['emit'],
  now: () => number
): boolean {
  const decoded = decodeDshTranscriptEvent(line, 'dsh-job-observer')
  if (!decoded) {
    return false
  }
  if (decoded.kind === 'job-settled') {
    emit(DSH_JOB_SETTLED_METHOD, {
      jobId: decoded.jobId,
      ...(decoded.jobKind ? { kind: decoded.jobKind } : {}),
      ...(decoded.label ? { label: decoded.label } : {}),
      status: decoded.status,
      ...(decoded.detail ? { detail: decoded.detail } : {}),
      ...(decoded.startedAt === null ? {} : { startedAt: decoded.startedAt }),
      ...(decoded.finishedAt === null ? {} : { finishedAt: decoded.finishedAt }),
      knownOnly: true
    })
    return true
  }
  if (decoded.kind === 'job-notice') {
    const noticed = parseDshCompletionNoticeText(decoded.text, decoded.timestamp ?? now())
    if (!noticed) {
      return false
    }
    emit(DSH_JOB_SETTLED_METHOD, {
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
    })
    return true
  }
  return false
}

async function readObservedLogDelta(
  filePath: string,
  size: number,
  cursor: ObserverCursor,
  isDisposed: () => boolean,
  onLine: (line: string) => boolean
): Promise<boolean> {
  if (size <= cursor.offset) {
    if (size < cursor.offset) {
      cursor.offset = 0
      cursor.remainder = ''
    }
    return false
  }
  const handle = await open(filePath, 'r')
  let emitted = false
  try {
    let position = cursor.offset
    while (position < size && !isDisposed()) {
      const chunkLen = Math.min(MAX_READ_BYTES, size - position)
      const buffer = Buffer.allocUnsafe(chunkLen)
      const { bytesRead } = await handle.read(buffer, 0, chunkLen, position)
      if (bytesRead <= 0) {
        break
      }
      position += bytesRead
      const text = cursor.remainder + buffer.subarray(0, bytesRead).toString('utf8')
      const lines = text.split('\n')
      cursor.remainder = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed && onLine(trimmed)) {
          emitted = true
        }
      }
    }
    cursor.offset = position
  } finally {
    await handle.close().catch(() => undefined)
  }
  return emitted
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
  const launchCwd =
    'cwd' in input.launch && typeof input.launch.cwd === 'string' ? input.launch.cwd : undefined
  const resolveLogPath =
    options.resolveLogPath ??
    (() =>
      findDshCanonicalSessionLog({
        providerSessionId: input.providerSessionId,
        store: join(resolveDshHomeForEnv(input.launch.env), 'sessions'),
        workspaceCwd: launchCwd
      }))

  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let active = false
  let pendingActivate = false
  let logPath: string | null = null
  const cursor: ObserverCursor = { offset: 0, remainder: '' }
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

  const schedule = (delayMs = pollMs): void => {
    if (disposed || paused || !started || !active || timer !== undefined) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      void poll()
    }, delayMs)
    timer.unref?.()
  }

  const poll = async (): Promise<void> => {
    if (disposed || paused || !started || !active || inFlight) {
      return
    }
    const run = (async () => {
      const path = logPath ?? (await resolveLogPath().catch(() => null))
      if (!path || path.endsWith('.zstd')) {
        if (input.now() - lastProgressAt >= quietMs) {
          active = false
        }
        return
      }
      logPath = path
      const info = await stat(path).catch(() => null)
      if (!info || !info.isFile()) {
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
        () => disposed,
        (line) => emitObservedDshLine(line, input.emit, input.now)
      ).catch(() => false)
      if (emitted) {
        lastProgressAt = input.now()
      } else if (input.now() - lastProgressAt >= quietMs && input.isParentTurnOpen?.() !== true) {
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
      if (active && !disposed && !paused && started) {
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
    void resolveLogPath()
      .then(async (path) => {
        if (!path || path.endsWith('.zstd') || disposed || initializedOffset) {
          return
        }
        const info = await stat(path).catch(() => null)
        if (info?.isFile() && !initializedOffset) {
          logPath = path
          cursor.offset = info.size
          initializedOffset = true
        }
      })
      .catch(() => undefined)
  }

  return {
    observeUpdate(update: unknown): void {
      if (disposed || !isRecord(update)) {
        return
      }
      if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
        return
      }
      if (
        isJobControlTitle(update.title) ||
        isJobControlTitle(update.name) ||
        isBackgroundShellUpdate(update)
      ) {
        activate()
      }
    },
    start(): void {
      if (disposed || started) {
        return
      }
      started = true
      if (pendingActivate) {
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
      if (started && active) {
        schedule(0)
      }
    },
    dispose(): void {
      disposed = true
      active = false
      clearTimer()
    }
  }
}

export const observeDshBackgroundJobs: AcpChildSessionObserverFactory = (input) =>
  createDshBackgroundJobObserver(input)
