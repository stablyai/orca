// Observes per-conversation Antigravity `transcript.jsonl` for silent `machine_generate.go`
// retries (`API error (attempt N): ...`) and enriches them with backoff delays from `acp-server-*.log`.

import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { AcpTurnRetryObserverFactory } from '../acp/launch/acp-launch-observers'
import { mapProviderRetryTurnActivity } from '../native-chat/agent-session-wire/providers/provider-retry-activity'
import {
  antigravityTranscriptPath,
  emptyFileTail,
  isMissingFsError,
  isSafeAntigravityConversationId,
  readAppendedLinesResult,
  resolveAntigravityBrainDir
} from './antigravity-brain-paths'
import { readAntigravityAcpLogTail } from './antigravity-oauth-network-error'
import {
  antigravityRetryDelayFromServerLog,
  parseAntigravityTranscriptRetryBatch
} from './antigravity-turn-retry-parser'

const CHANGE_DEBOUNCE_MS = 150
const MISSING_POLL_INITIAL_MS = 1_000
const MISSING_POLL_MAX_MS = 30_000
const MAX_MISSING_PROBES = 8
const MAX_WATCH_FAILURES = 2

export const observeAntigravityTurnRetries: AcpTurnRetryObserverFactory = ({
  launch,
  providerSessionId,
  pid,
  now,
  publish
}) => {
  if (!isSafeAntigravityConversationId(providerSessionId)) {
    return null
  }
  const transcriptPath = antigravityTranscriptPath(
    resolveAntigravityBrainDir(launch),
    providerSessionId
  )
  const canReadServerLog =
    launch.sessionStoreArgs?.includes('--app-data-dir') === true || pid !== undefined
  const turnOpenedAt = now()
  const tail = emptyFileTail()

  let disposed = false
  let visible = false
  let initialized = false
  let reading = false
  let rescanNeeded = false
  let watchDisabled = false
  let watchFailures = 0
  let missingProbes = 0
  let missingDelayMs = MISSING_POLL_INITIAL_MS
  let progressGeneration = 0
  let lastStepIndex = -1
  let minCreatedAtMs = turnOpenedAt
  let fileWatcher: FSWatcher | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let missingTimer: ReturnType<typeof setTimeout> | undefined

  const clearHint = (): void => {
    if (visible) {
      visible = false
      publish(null)
    }
  }
  const closeFileWatcher = (): void => {
    fileWatcher?.close()
    fileWatcher = null
  }
  const scheduleRead = (): void => {
    if (disposed || debounceTimer) {
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void runRead()
    }, CHANGE_DEBOUNCE_MS)
    debounceTimer.unref?.()
  }
  const scheduleMissingCheck = (): void => {
    if (
      disposed ||
      watchDisabled ||
      missingTimer ||
      fileWatcher ||
      missingProbes >= MAX_MISSING_PROBES
    ) {
      return
    }
    missingProbes += 1
    const delay = missingDelayMs
    missingDelayMs = Math.min(missingDelayMs * 2, MISSING_POLL_MAX_MS)
    missingTimer = setTimeout(() => {
      missingTimer = undefined
      void attachWatcherAndRead()
    }, delay)
    missingTimer.unref?.()
  }
  const recordWatchFailure = (): void => {
    watchFailures += 1
    if (watchFailures >= MAX_WATCH_FAILURES) {
      watchDisabled = true
    } else {
      scheduleMissingCheck()
    }
  }

  // Watch the single transcript file (kqueue on macOS), never a directory (avoids FSEvents close stalls).
  function attachFileWatcher(): boolean {
    if (disposed || watchDisabled || fileWatcher) {
      return fileWatcher !== null
    }
    try {
      const watcher = watch(transcriptPath, { persistent: false }, (eventType) => {
        if (disposed || fileWatcher !== watcher) {
          return
        }
        if (eventType === 'rename') {
          closeFileWatcher()
          scheduleMissingCheck()
          return
        }
        watchFailures = missingProbes = 0
        missingDelayMs = MISSING_POLL_INITIAL_MS
        scheduleRead()
      })
      watcher.on('error', () => {
        if (!disposed && fileWatcher === watcher) {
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
    if (disposed || watchDisabled) {
      return
    }
    let missing = false
    const st = await stat(transcriptPath).catch((error: unknown) => {
      missing = isMissingFsError(error)
      return null
    })
    if (disposed || watchDisabled) {
      return
    }
    if (!st?.isFile()) {
      if (missing) {
        initialized = true
      }
      scheduleMissingCheck()
      return
    }
    if (!initialized) {
      Object.assign(tail, { offset: st.size, mtimeMs: st.mtimeMs, size: st.size })
      initialized = true
    }
    if (attachFileWatcher()) {
      await runRead()
    }
  }

  async function runRead(): Promise<void> {
    if (disposed) {
      return
    }
    if (reading) {
      rescanNeeded = true
      return
    }
    reading = true
    try {
      const prevOffset = tail.offset
      const result = await readAppendedLinesResult(transcriptPath, tail)
      if (disposed) {
        return
      }
      if (result.status === 'missing') {
        closeFileWatcher()
        scheduleMissingCheck()
        return
      }
      if (
        result.status === 'observed' &&
        tail.offset !== prevOffset &&
        tail.offset > 0 &&
        tail.offset < tail.size
      ) {
        rescanNeeded = true
      }
      if (result.lines.length === 0) {
        return
      }
      const parsed = parseAntigravityTranscriptRetryBatch(result.lines, {
        minCreatedAtMs,
        lastStepIndex,
        fallbackNow: now(),
        trackClear: visible
      })
      lastStepIndex = parsed.lastStepIndex
      if (disposed) {
        return
      }
      if (parsed.cleared) {
        clearHint()
        return
      }
      if (!parsed.retry) {
        return
      }
      const { retry } = parsed
      const gen = progressGeneration
      const logText = canReadServerLog
        ? await readAntigravityAcpLogTail({
            args: launch.args,
            cwd: launch.cwd ?? process.cwd(),
            env: launch.env,
            pid,
            launchedAtMs: Math.min(turnOpenedAt, retry.createdAtMs)
          }).catch(() => null)
        : null
      if (disposed || gen !== progressGeneration) {
        return
      }
      const timing = logText ? antigravityRetryDelayFromServerLog(logText, retry) : undefined
      visible = true
      publish(
        mapProviderRetryTurnActivity({
          ...retry.classification,
          attempt: retry.attempt,
          observedAt: timing?.observedAt ?? retry.createdAtMs,
          delayMs: timing?.delayMs
        })
      )
    } catch {
      // Transient filesystem errors resolve on the next append.
    } finally {
      reading = false
      if (!disposed && rescanNeeded) {
        rescanNeeded = false
        scheduleRead()
      }
    }
  }

  void attachWatcherAndRead()

  return {
    progress() {
      progressGeneration += 1
      minCreatedAtMs = now()
      clearHint()
      if (
        !disposed &&
        !watchDisabled &&
        !fileWatcher &&
        !missingTimer &&
        missingProbes >= MAX_MISSING_PROBES
      ) {
        missingProbes = MAX_MISSING_PROBES - 1
        void attachWatcherAndRead()
      }
    },
    dispose() {
      disposed = true
      clearTimeout(debounceTimer)
      clearTimeout(missingTimer)
      debounceTimer = missingTimer = undefined
      closeFileWatcher()
      clearHint()
    }
  }
}
