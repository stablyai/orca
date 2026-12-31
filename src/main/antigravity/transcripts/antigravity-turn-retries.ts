// Observes per-conversation Antigravity `transcript.jsonl` for silent `machine_generate.go`
// retries (`API error (attempt N): ...`) and enriches them with backoff delays from `acp-server-*.log`.

import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import type {
  AcpSettledTurnHistory,
  AcpTurnRetryObserverFactory
} from '../../acp/launch/acp-launch-observers'
import {
  antigravityTranscriptPath,
  emptyFileTail,
  isSafeAntigravityConversationId,
  readAppendedLinesResult,
  resolveAntigravityBrainDir
} from './antigravity-brain-paths'
import { readAntigravityAcpLogTail } from '../login/antigravity-oauth-network-error'
import {
  parseAntigravityTranscriptRetryBatch,
  toAntigravityRetryTurnActivity
} from './antigravity-turn-retry-parser'
import { isFileMissing } from '#shared/errors/errno-code'

const CHANGE_DEBOUNCE_MS = 150
const MISSING_POLL_INITIAL_MS = 1_000
const MISSING_POLL_MAX_MS = 30_000
const MAX_MISSING_PROBES = 8
const MAX_WATCH_FAILURES = 2
const MTIME_SKEW_GRACE_MS = 10

async function retractDiscardedReplies(
  history: AcpSettledTurnHistory,
  providerSessionId: string,
  transcriptPath: string,
  turnStart: number
): Promise<void> {
  // Progress seeks past retry hints. Recheck this turn's compact log once for an explicit discard.
  const settledTail = { ...emptyFileTail(), offset: turnStart }
  const { size: end } = await stat(transcriptPath)
  let previousOffset: number
  do {
    history.assertCurrent()
    previousOffset = settledTail.offset
    const { lines } = await readAppendedLinesResult(transcriptPath, settledTail)
    if (lines.some((line) => line.includes('A response attempt was discarded'))) {
      const { reconcileAntigravityDiscardedReplies } =
        await import('./antigravity-transcript-reconcile')
      await reconcileAntigravityDiscardedReplies(history, providerSessionId, transcriptPath)
      return
    }
  } while (settledTail.offset > previousOffset && settledTail.offset < end)
}

export const observeAntigravityTurnRetries: AcpTurnRetryObserverFactory = (input) => {
  const { launch, providerSessionId, pid, now, publish } = input
  if (!isSafeAntigravityConversationId(providerSessionId)) {
    return null
  }
  const transcriptPath = antigravityTranscriptPath(
    resolveAntigravityBrainDir(launch),
    providerSessionId
  )
  const turnOpenedAt = now()
  const tail = emptyFileTail()
  let turnStart: number | undefined
  const s = {
    disposed: false,
    visible: false,
    initialized: false,
    rescanNeeded: false,
    pendingProgressSeek: false,
    watchDisabled: false,
    watchFailures: 0,
    missingProbes: 0,
    missingDelayMs: MISSING_POLL_INITIAL_MS,
    progressGeneration: 0,
    lastProgressSeekSec: -1,
    lastStepIndex: -1,
    minCreatedAtMs: turnOpenedAt
  }
  let mode: 'idle' | 'seeking' | 'reading' = 'idle'
  let fileWatcher: FSWatcher | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let missingTimer: ReturnType<typeof setTimeout> | undefined

  const seekTail = (st: { size: number; mtimeMs: number }): void => {
    tail.offset = tail.size = st.size
    tail.mtimeMs = st.mtimeMs
    tail.remainder = Buffer.alloc(0)
  }
  const clearHint = (): void => {
    if (s.visible) {
      s.visible = false
      publish(null)
    }
  }
  const isWatching = (): boolean => !s.disposed && !s.watchDisabled && fileWatcher !== null
  const closeFileWatcher = (): void => {
    fileWatcher?.close()
    fileWatcher = null
    clearTimeout(debounceTimer)
    debounceTimer = undefined
    s.pendingProgressSeek = s.rescanNeeded = false
  }
  const canScheduleMissing = (): boolean =>
    !s.disposed && !s.watchDisabled && !missingTimer && !fileWatcher
  const scheduleTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(fn, ms)
    timer.unref?.()
    return timer
  }
  const scheduleRead = (): void => {
    if (!isWatching() || debounceTimer) {
      return
    }
    debounceTimer = scheduleTimer(() => {
      debounceTimer = undefined
      void runRead()
    }, CHANGE_DEBOUNCE_MS)
  }
  const scheduleMissingCheck = (): void => {
    if (!canScheduleMissing() || s.missingProbes >= MAX_MISSING_PROBES) {
      return
    }
    s.missingProbes += 1
    const delay = s.missingDelayMs
    s.missingDelayMs = Math.min(s.missingDelayMs * 2, MISSING_POLL_MAX_MS)
    missingTimer = scheduleTimer(() => {
      missingTimer = undefined
      void attachWatcherAndRead()
    }, delay)
  }
  const recordWatchFailure = (): void => {
    s.watchFailures += 1
    if (s.watchFailures >= MAX_WATCH_FAILURES) {
      s.watchDisabled = true
    } else {
      scheduleMissingCheck()
    }
  }
  const flushPending = (): void => {
    if (!isWatching()) {
      return
    }
    if (s.pendingProgressSeek) {
      void runRead()
    } else if (s.rescanNeeded) {
      s.rescanNeeded = false
      scheduleRead()
    }
  }

  // Watch the single transcript file (kqueue on macOS), never a directory (avoids FSEvents close stalls).
  function attachFileWatcher(): boolean {
    if (s.disposed || s.watchDisabled || fileWatcher) {
      return fileWatcher !== null
    }
    try {
      const watcher = watch(transcriptPath, { persistent: false }, (eventType) => {
        if (s.disposed || fileWatcher !== watcher) {
          return
        }
        if (eventType === 'rename') {
          closeFileWatcher()
          scheduleMissingCheck()
          return
        }
        s.watchFailures = s.missingProbes = 0
        s.missingDelayMs = MISSING_POLL_INITIAL_MS
        scheduleRead()
      })
      watcher.on('error', () => {
        if (!s.disposed && fileWatcher === watcher) {
          closeFileWatcher()
          recordWatchFailure()
        }
      })
      fileWatcher = watcher
      return true
    } catch {
      recordWatchFailure()
      return false
    }
  }

  async function attachWatcherAndRead(): Promise<void> {
    if (s.disposed || s.watchDisabled) {
      return
    }
    const gen = s.progressGeneration
    let missing = false
    const st = await stat(transcriptPath).catch((error: unknown) => {
      missing = isFileMissing(error)
      return null
    })
    if (s.disposed || s.watchDisabled) {
      return
    }
    if (!st?.isFile()) {
      s.pendingProgressSeek = false
      if (missing) {
        s.initialized = true
      }
      scheduleMissingCheck()
      return
    }
    const staleBeforeProgress =
      !fileWatcher &&
      s.progressGeneration > 0 &&
      st.mtimeMs < s.minCreatedAtMs - MTIME_SKEW_GRACE_MS
    if (!s.initialized || staleBeforeProgress) {
      seekTail(st)
      s.initialized = true
    }
    if (gen !== s.progressGeneration) {
      s.pendingProgressSeek = true
    }
    if (attachFileWatcher()) {
      await runRead()
    } else {
      s.pendingProgressSeek = false
    }
  }

  async function runRead(): Promise<void> {
    if (!isWatching()) {
      return
    }
    if (mode !== 'idle') {
      s.rescanNeeded = true
      return
    }
    mode = s.pendingProgressSeek ? 'seeking' : 'reading'
    try {
      if (mode === 'seeking') {
        s.pendingProgressSeek = s.rescanNeeded = false
        const st = await stat(transcriptPath).catch(() => null)
        if (!s.disposed && st?.isFile()) {
          seekTail(st)
        }
        return
      }
      const gen = s.progressGeneration
      const prevOffset = tail.offset
      const result = await readAppendedLinesResult(transcriptPath, tail)
      if (s.disposed) {
        return
      }
      if (result.status === 'missing') {
        closeFileWatcher()
        scheduleMissingCheck()
        return
      }
      const unread = tail.offset !== prevOffset && tail.offset > 0 && tail.offset < tail.size
      if (result.status === 'observed' && unread) {
        s.rescanNeeded = true
      }
      if (gen !== s.progressGeneration || result.lines.length === 0) {
        return
      }
      const parsed = parseAntigravityTranscriptRetryBatch(result.lines, {
        minCreatedAtMs: s.minCreatedAtMs,
        lastStepIndex: s.lastStepIndex,
        fallbackNow: now(),
        trackClear: s.visible
      })
      s.lastStepIndex = parsed.lastStepIndex
      if (parsed.cleared) {
        clearHint()
      } else if (parsed.retry) {
        const logText = await readAntigravityAcpLogTail({
          args: launch.args,
          cwd: launch.cwd ?? process.cwd(),
          env: launch.env,
          pid,
          launchedAtMs: Math.min(turnOpenedAt, parsed.retry.createdAtMs),
          requirePidMatch: true
        }).catch(() => null)
        if (!s.disposed && gen === s.progressGeneration) {
          s.visible = true
          publish(toAntigravityRetryTurnActivity(parsed.retry, logText))
        }
      }
    } catch {
      // Transient filesystem errors resolve on the next append.
    } finally {
      mode = 'idle'
      flushPending()
    }
  }

  void attachWatcherAndRead()

  return {
    progress(assistantMessageId) {
      if (turnStart === undefined && assistantMessageId?.startsWith('step-')) {
        turnStart = tail.offset
      }
      const atMs = now()
      s.progressGeneration += 1
      s.minCreatedAtMs = atMs
      const hadDebounce = debounceTimer !== undefined
      const hadVisible = s.visible
      clearTimeout(debounceTimer)
      debounceTimer = undefined
      clearHint()
      if (s.disposed || s.watchDisabled) {
        return
      }
      if (fileWatcher !== null) {
        const atSec = Math.floor(atMs / 1000)
        const needsSeek =
          hadDebounce ||
          hadVisible ||
          mode === 'reading' ||
          s.rescanNeeded ||
          s.lastProgressSeekSec !== atSec
        if (needsSeek) {
          s.lastProgressSeekSec = atSec
          s.pendingProgressSeek = true
          if (mode === 'idle') {
            void runRead()
          }
        }
        return
      }
      if (!missingTimer && s.missingProbes >= MAX_MISSING_PROBES) {
        s.missingProbes = MAX_MISSING_PROBES - 1
        void attachWatcherAndRead()
      }
    },
    async settled(history) {
      if (turnStart === undefined) {
        return
      }
      try {
        await retractDiscardedReplies(history, providerSessionId, transcriptPath, turnStart)
      } catch {
        // An unavailable transcript or a changed owner can still reconcile at rest.
      }
    },
    dispose() {
      s.disposed = true
      clearTimeout(missingTimer)
      missingTimer = undefined
      closeFileWatcher()
      clearHint()
    }
  }
}
