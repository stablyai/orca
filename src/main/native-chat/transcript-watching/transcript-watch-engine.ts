import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-decoded-line'
import type { NativeChatTurnLifecycle } from '../../../shared/native-chat/native-chat-types'
import {
  boundaryFingerprint,
  createCompressedFailureGuard,
  readTranscriptFileVersion,
  transcriptFileReplacement,
  transcriptFileVersionChanged,
  type TranscriptFileVersion
} from './transcript-file-version'
import {
  createIncrementalTranscriptState,
  readIncrementalTranscriptMessages,
  resetIncrementalTranscriptState
} from './transcript-incremental-reader'
import {
  nativeChatLineDecoderForAgent,
  readNativeChatTranscriptTailFile
} from '../transcript-tail-reader'
import { emitTranscriptUnavailableSnapshot } from './transcript-unavailable-snapshot'
import { transcriptWatcherPathIsInstallable } from './transcript-watcher-install-probe'
import { nativeChatTurnLifecycleDecoderForAgent } from '../transcript-decoding/transcript-turn-lifecycle'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from './transcript-watch-contract'
import { createTranscriptWatchScheduler } from './transcript-watch-scheduler'
import { WslTranscriptFsError } from '../transcript-filesystem/wsl-transcript-fs-error'
import {
  createRunningGuardedTranscriptNativeWatcher,
  isWslTranscriptWatcherPath,
  transcriptWatcherPathIsRunning
} from '../transcript-filesystem/wsl-transcript-watcher-running-guard'
import { observeWslTranscriptRunningState } from '../transcript-filesystem/wsl-transcript-running-observer'
import { trackActiveNativeChatWatcher } from './transcript-watcher-count'

export async function installTranscriptWatcher(
  filePath: string,
  decode: NativeChatLineDecoder,
  args: SubscribeNativeChatTranscriptArgs,
  signal?: AbortSignal,
  createSnapshotDecode?: () => NativeChatLineDecoder
): Promise<NativeChatTranscriptSubscription | null> {
  const isWslPath = isWslTranscriptWatcherPath(filePath)
  const zst = createCompressedFailureGuard(filePath)
  if (!(await transcriptWatcherPathIsInstallable(filePath, signal))) {
    return null
  }
  const { onAppend, onInitialSnapshot, onReplace, initialLimit } = args
  const decodeLifecycle = nativeChatTurnLifecycleDecoderForAgent(args.agent)

  const state = createIncrementalTranscriptState()
  let watchedVersion: TranscriptFileVersion | null = null
  let initialDrain = true,
    initialErrorEmitted = false
  let closed = false
  // Abort detaches gate waiters immediately and prevents in-flight drains admitting work after teardown.
  const gateAbort = new AbortController()
  let reading = false
  let pendingReadRequested = false
  let rotationRetryCount = 0

  function scheduleRotationRetry(): void {
    if (closed) {
      return
    }
    const retryDelay = Math.min(25 * 2 ** Math.min(rotationRetryCount, 7), 2_000)
    if (scheduler.scheduleRetry(retryDelay)) {
      rotationRetryCount += 1
    }
  }

  async function readAndEmitAppends(): Promise<void> {
    let lifecycle: NativeChatTurnLifecycle | undefined
    const remaining = await readIncrementalTranscriptMessages(
      filePath,
      state,
      decode,
      (messages) => {
        if (!closed) {
          onAppend(messages)
        }
      },
      decodeLifecycle ?? undefined,
      (nextLifecycle) => (lifecycle = nextLifecycle),
      gateAbort.signal,
      args.sourceOrder
    )
    if (!closed && (remaining.length > 0 || lifecycle)) {
      onAppend(remaining, lifecycle)
    }
  }

  async function readSnapshot(limit: number) {
    // Why: a forward append decoder cannot canonicalize a reverse scan; build a reverse one.
    const snapshotDecode =
      createSnapshotDecode?.() ?? nativeChatLineDecoderForAgent(args.agent, 'reverse') ?? decode
    // Why: a reused decoder carries primed forward dedup state that would discard this scan's answer.
    snapshotDecode.resetState?.()
    return readNativeChatTranscriptTailFile(
      filePath,
      limit,
      snapshotDecode,
      false,
      undefined,
      decodeLifecycle,
      gateAbort.signal,
      (boundary) => (state.boundary = boundary),
      args.sourceOrder
    )
  }

  async function finishSuccessfulDrain(startVersion: TranscriptFileVersion): Promise<void> {
    zst.clear()
    const completedVersion = await readTranscriptFileVersion(filePath, gateAbort.signal)
    // Writes racing this drain need another pass even at new EOF; timestamp-only rewrites may replace content.
    const replaced = transcriptFileVersionChanged(completedVersion, startVersion)
    watchedVersion = replaced ? startVersion : completedVersion
    pendingReadRequested ||= replaced
    pendingReadRequested ||= completedVersion.size !== state.offset
    if (closed) {
      return
    }
    if (!nativeWatcher.needsRebind() || nativeWatcher.bind()) {
      rotationRetryCount = 0
      return
    }
    if (!isWslPath) {
      scheduleRotationRetry()
    }
  }

  async function drainOnce(): Promise<void> {
    const current = await readTranscriptFileVersion(filePath, gateAbort.signal)
    if (zst.begin(current)) {
      return
    }
    const currentBoundary = await boundaryFingerprint(filePath, state.offset, gateAbort.signal)
    if (closed) {
      return
    }
    const { identityChanged, contentReplaced } = transcriptFileReplacement(
      current,
      watchedVersion,
      state,
      currentBoundary,
      zst.active && !initialDrain
    )
    if (identityChanged) {
      nativeWatcher.invalidate()
    }
    if (contentReplaced) {
      resetIncrementalTranscriptState(state)
    }
    watchedVersion ??= current

    const emitSnap = async (
      limit: number,
      emit: (s: Awaited<ReturnType<typeof readSnapshot>>) => void
    ) => {
      const s = await readSnapshot(limit)
      if (!closed) {
        state.offset = state.pendingStart = s.consumedTo
        state.latestTimestamp = s.latestTimestamp ?? Number.NEGATIVE_INFINITY
        // Why: a reverse snapshot leaves dedup state at its oldest turn; reseed at the boundary.
        decode.primeFromSnapshot?.(s.messages)
        emit(s)
      }
    }
    const wantsSnap = initialLimit !== undefined || zst.active
    const snapLimit = initialLimit ?? Number.MAX_SAFE_INTEGER
    if (contentReplaced && !initialDrain && onReplace && wantsSnap) {
      await emitSnap(snapLimit, (s) =>
        onReplace(s.messages, s.hasMore, s.beforeOffset, s.lifecycle)
      )
    } else if (initialDrain && onInitialSnapshot) {
      if (wantsSnap) {
        await emitSnap(snapLimit, (s) => {
          initialDrain = false
          onInitialSnapshot(s.messages, s.hasMore, s.beforeOffset, undefined, s.lifecycle)
        })
      } else {
        initialDrain = false
        let lifecycle: NativeChatTurnLifecycle | undefined
        const messages = await readIncrementalTranscriptMessages(
          filePath,
          state,
          decode,
          undefined,
          decodeLifecycle ?? undefined,
          (nextLifecycle) => {
            lifecycle = nextLifecycle
          },
          gateAbort.signal,
          args.sourceOrder
        )
        if (closed) {
          return
        }
        onInitialSnapshot(messages, false, 0, undefined, lifecycle)
      }
    } else if (zst.active && (initialDrain || contentReplaced)) {
      await emitSnap(Number.MAX_SAFE_INTEGER, (s) => {
        initialDrain = false
        if (s.messages.length > 0 || s.lifecycle) {
          onAppend(s.messages, s.lifecycle)
        }
      })
    } else if (!zst.active) {
      initialDrain = false
      await readAndEmitAppends()
    }
    if (!closed) {
      await finishSuccessfulDrain(current)
    }
  }

  async function drain(runningChecked = false): Promise<void> {
    if (closed) {
      return
    }
    if (isWslPath && !runningChecked && !(await transcriptWatcherPathIsRunning(filePath))) {
      nativeWatcher.invalidate()
      initialErrorEmitted ||=
        !closed && initialDrain && emitTranscriptUnavailableSnapshot(onInitialSnapshot)
      return
    }
    if (reading) {
      pendingReadRequested = true
      return
    }
    reading = true
    try {
      do {
        pendingReadRequested = false
        try {
          await drainOnce()
        } catch (error) {
          const skipRetry = zst.recordFailure(error)
          // Recreated files detach fs.watch: retry with capped backoff until replacement or teardown.
          // Report one initial error but retain initialDrain so recovery can replace it with a real snapshot.
          initialErrorEmitted ||=
            !closed &&
            initialDrain &&
            emitTranscriptUnavailableSnapshot(
              onInitialSnapshot,
              error instanceof WslTranscriptFsError ? error.message : undefined
            )
          if (!isWslPath && !skipRetry) {
            scheduleRotationRetry()
          }
          break
        }
      } while (pendingReadRequested && !closed)
    } finally {
      reading = false
    }
  }

  async function reconcileKnownRunning(): Promise<void> {
    if (closed) {
      return
    }
    try {
      const current = await readTranscriptFileVersion(filePath, gateAbort.signal)
      if (closed || zst.shouldSkip(current)) {
        return
      }
      const versionChanged =
        watchedVersion === null || transcriptFileVersionChanged(current, watchedVersion)
      if (versionChanged || current.size !== state.offset || nativeWatcher.needsRebind()) {
        await drain(true)
      }
    } catch {
      // WSL retries wait for the next shared running-state observation.
      await (isWslPath ? undefined : drain())
    }
  }

  const scheduler = createTranscriptWatchScheduler({
    debounceMs: args.debounceMs,
    reconciliationIntervalMs: args.reconciliationIntervalMs,
    drain: () => void drain(),
    reconcile: reconcileKnownRunning
  })
  const nativeWatcher = createRunningGuardedTranscriptNativeWatcher(
    filePath,
    () => scheduler.scheduleEventDrain(),
    scheduleRotationRetry
  )

  nativeWatcher.bind()
  const stopWslObservation = isWslPath
    ? observeWslTranscriptRunningState(
        filePath,
        () => reconcileKnownRunning(),
        () => nativeWatcher.invalidate()
      )
    : () => {}
  trackActiveNativeChatWatcher(1)
  if (!isWslPath) {
    scheduler.startReconciliation()
  }
  scheduler.scheduleEventDrain()

  return {
    watching: true,
    unsubscribe: () => {
      if (closed) {
        return
      }
      closed = true
      gateAbort.abort(new Error('Native Chat transcript watcher unsubscribed'))
      scheduler.dispose()
      stopWslObservation()
      nativeWatcher.dispose()
      trackActiveNativeChatWatcher(-1)
    }
  }
}
