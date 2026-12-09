// Tail `agy acp`'s per-process glog file while a turn is active and emit live retry activity.

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AcpSessionActivityObserver,
  AcpSessionActivityObserverFactory
} from '../acp/launch/acp-session-activity-observer'
import { ANTIGRAVITY_RETRY_ACTIVITY_METHOD } from '../acp/acp-dialects/antigravity-retry-activity'
import {
  emptyFileTail,
  readAntigravityGoFlag,
  readAppendedLines,
  resolveAntigravityAppDataDir,
  seedFileTailAtEnd,
  type FileTail
} from './antigravity-brain-paths'
import {
  parseAntigravityRetryLogLine,
  type AntigravityRetryLogEntry
} from './antigravity-retry-log-parser'

const DEFAULT_POLL_MS = 1_000
const FALLBACK_LOG_WINDOW_MS = 5_000
const ACP_SERVER_LOG_FILE = /^acp-server-\d{8}_\d{6}-(\d+)\.log$/
const LOG_FILE_FLAGS = ['--log-file', '--cli_log_file', '-log-file', '-cli_log_file'] as const

export type AntigravityRetryLogObserverOptions = {
  logDir?: string
  logFile?: string
  pollMs?: number
}

async function findAcpServerLogFile(
  logDir: string,
  targetPid: number | undefined,
  startedAt: number
): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(logDir)
  } catch {
    return null
  }
  const pidMatches: string[] = []
  const candidates: string[] = []
  for (const name of names) {
    const match = ACP_SERVER_LOG_FILE.exec(name)
    if (!match) {
      continue
    }
    candidates.push(name)
    if (targetPid !== undefined && Number(match[1]) === targetPid) {
      pidMatches.push(name)
    }
  }
  if (pidMatches.length > 0) {
    pidMatches.sort()
    const matched = pidMatches.at(-1)
    if (matched) {
      return join(logDir, matched)
    }
  }
  // Wrapper shims can spawn agy under a child PID; fall back to the newest recent server log.
  let newestPath: string | null = null
  let newestMtime = startedAt - FALLBACK_LOG_WINDOW_MS
  for (const name of candidates) {
    const fullPath = join(logDir, name)
    try {
      const st = await stat(fullPath)
      if (st.isFile() && st.mtimeMs >= newestMtime) {
        newestMtime = st.mtimeMs
        newestPath = fullPath
      }
    } catch {
      // Ignore files that disappear between readdir and stat.
    }
  }
  return newestPath
}

export function createAntigravityRetryLogObserver(
  input: Parameters<AcpSessionActivityObserverFactory>[0],
  options: AntigravityRetryLogObserverOptions = {}
): AcpSessionActivityObserver & {
  readyForTest: Promise<void>
  flushForTest: () => Promise<void>
} {
  const { providerSessionId, pid, emit, now } = input
  const explicitLogFile =
    options.logFile ?? readAntigravityGoFlag(input.launch.args, LOG_FILE_FLAGS)
  const logDir = options.logDir ?? join(resolveAntigravityAppDataDir(input.launch), 'log')
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const startedAt = now()
  const tail: FileTail = emptyFileTail()

  let boundLogFile: string | null = explicitLogFile ?? null
  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let hasOpenTurn = false
  let activePoll: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const seedInitialCursor = async (): Promise<void> => {
    if (!boundLogFile) {
      boundLogFile = await findAcpServerLogFile(logDir, pid(), startedAt)
    }
    if (boundLogFile) {
      await seedFileTailAtEnd(boundLogFile, tail)
    }
  }

  const seedPromise = seedInitialCursor().catch(() => undefined)

  const schedule = (): void => {
    if (disposed || !started || paused || !hasOpenTurn) {
      clearTimer()
      return
    }
    if (timer !== null) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      void runPoll()
    }, pollMs)
    timer.unref?.()
  }

  const runPoll = async (): Promise<void> => {
    if (disposed || !started || paused || !hasOpenTurn || activePoll) {
      return
    }
    activePoll = (async () => {
      try {
        await seedPromise
        if (disposed || paused || !hasOpenTurn) {
          return
        }
        if (!boundLogFile) {
          boundLogFile = await findAcpServerLogFile(logDir, pid(), startedAt)
          if (!boundLogFile) {
            return
          }
        }
        const lines = await readAppendedLines(boundLogFile, tail)
        if (disposed || paused || !hasOpenTurn || lines.length === 0) {
          return
        }
        let latest: AntigravityRetryLogEntry | null = null
        for (const line of lines) {
          const parsed = parseAntigravityRetryLogLine(line)
          if (parsed) {
            latest = parsed
          }
        }
        if (latest) {
          emit(ANTIGRAVITY_RETRY_ACTIVITY_METHOD, {
            sessionId: providerSessionId,
            retry: latest
          })
        }
      } catch {
        // A log file may rotate or be unavailable momentarily; retry on the next tick.
      } finally {
        activePoll = null
        schedule()
      }
    })()
    await activePoll
  }

  return {
    start: () => {
      if (disposed || started) {
        return
      }
      started = true
      schedule()
    },
    pause: () => {
      if (disposed || paused) {
        return
      }
      paused = true
      clearTimer()
    },
    resume: () => {
      if (disposed || !paused) {
        return
      }
      paused = false
      schedule()
    },
    onTurnChange: (openTurnId) => {
      if (disposed) {
        return
      }
      hasOpenTurn = openTurnId !== null
      if (hasOpenTurn) {
        schedule()
      } else {
        clearTimer()
      }
    },
    dispose: () => {
      disposed = true
      hasOpenTurn = false
      paused = false
      clearTimer()
    },
    readyForTest: seedPromise,
    flushForTest: async () => {
      started = true
      hasOpenTurn = true
      while (activePoll) {
        await activePoll
      }
      await runPoll()
      clearTimer()
    }
  }
}

export const observeAntigravityRetryActivity: AcpSessionActivityObserverFactory = (input) =>
  createAntigravityRetryLogObserver(input)
