import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  mobileSnapshotByteBudget,
  sendMobileResizeRestream,
  sendSnapshotFrames,
  serializeStableMobileRendererSnapshot
} from './terminal-snapshot-publication'
import { updateViewportForClient } from './terminal-viewport-update'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'
import { deepenHeadlessCopyToDesktopDepth } from './headless-copy-desktop-depth'
import type { TerminalOutputCredit } from './terminal-output-credit'
import { sendProviderReplacementScreen } from './terminal-provider-replacement-screen'

export function startRendererMountWait(
  args: TerminalSubscriptionArgs,
  state: TerminalSubscribeBinaryState
): Promise<boolean> {
  const { runtime, ptyId, serializerGenerationBeforeMobileFit, registration } = args
  const { signal } = registration
  // Idle PTYs emit no later bytes; wait for evidence this remount settled before replay.
  const mountWaitController = new AbortController()
  const abortMountWait = (): void => mountWaitController.abort()
  state.abortRendererMountWait = abortMountWait
  if (signal.aborted) {
    abortMountWait()
  } else {
    signal.addEventListener('abort', abortMountWait, { once: true })
  }
  const rendererReadyPromise = runtime
    .waitForRendererTerminalSerializer(
      ptyId,
      serializerGenerationBeforeMobileFit,
      undefined,
      mountWaitController.signal
    )
    .catch(() => false)
  const finishMountWait = (): void => {
    signal.removeEventListener('abort', abortMountWait)
    if (state.abortRendererMountWait === abortMountWait) {
      state.abortRendererMountWait = () => {}
    }
  }
  void rendererReadyPromise.then(finishMountWait, finishMountWait)
  return rendererReadyPromise
}

export function activateTerminalSubscribeBinaryLive(
  args: TerminalSubscriptionArgs,
  state: TerminalSubscribeBinaryState,
  outputCredit: TerminalOutputCredit | null
): void {
  const { params, runtime, emit, ptyId, clientId, isMobile, supportsDesktopViewportClaims } = args
  const lateRendererReady = state.lateRendererReadyPromise
  state.lateRendererReadyPromise = null
  if (lateRendererReady) {
    void lateRendererReady
      .then(async (rendererReady) => {
        if (!rendererReady || state.closed) {
          return
        }
        state.outputBatcher?.flush()
        // Share frame metadata with the budget; differing recovery reasons previously undercounted the frame.
        const recoveryFrame = { kind: 'resized', reason: 'renderer-mount-ready' } as const
        const resizeGeneration = state.resizeGeneration
        const recovery = await serializeStableMobileRendererSnapshot(
          runtime,
          ptyId,
          mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, recoveryFrame)
        )
        if (state.closed) {
          return
        }
        if (state.resizeGeneration !== resizeGeneration || !recovery?.data.length) {
          return
        }
        // Without buffered-output gating, only exact renderer high-water can reset the client without erasing live bytes.
        if (recovery.seq !== runtime.getPtyOutputSequence(ptyId)) {
          return
        }
        if (state.canSeedHeadlessFromRenderer) {
          runtime.replaceHeadlessTerminalFromRendererSnapshotForRecovery(ptyId, recovery)
        }
        // Shipped clients apply resized snapshots in place, recovering blank xterm without resubscribe.
        const recoveryStats = sendSnapshotFrames(state.sendFrame, {
          ...recoveryFrame,
          cols: recovery.cols,
          rows: recovery.rows,
          displayMode: state.displayMode,
          source: recovery.source,
          truncated: false,
          truncatedByByteBudget: recovery.truncatedByByteBudget,
          data: recovery.data
        })
        if (typeof recovery.seq === 'number') {
          outputCredit?.dropOutputCoveredBySnapshot(recovery.seq)
        }
        state.lastResizeCols = recovery.cols
        console.log('[mobile-terminal-stream] recovery snapshot', {
          terminal: params.terminal,
          streamId: state.streamId,
          reason: 'renderer-mount-ready',
          bytes: recoveryStats.bytes,
          chunks: recoveryStats.chunks,
          scrollbackRows: recovery.scrollbackRows,
          truncatedByByteBudget: recovery.truncatedByByteBudget === true
        })
        if (state.canSeedHeadlessFromRenderer) {
          await deepenHeadlessCopyToDesktopDepth(runtime, ptyId, recovery, () => !state.closed)
        }
      })
      .catch(() => {})
  }
  const sendResizedFrame = (event: {
    cols: number
    rows: number
    displayMode: string
    reason: string
    seq?: number
  }): void => {
    state.lastResizeCols = event.cols
    state.sendFrame(
      TerminalStreamOpcode.Resized,
      encodeTerminalStreamJson({
        cols: event.cols,
        rows: event.rows,
        displayMode: event.displayMode,
        reason: event.reason,
        seq: event.seq
      })
    )
  }
  state.unsubscribeResize = runtime.subscribeToTerminalResize(ptyId, (event) => {
    state.outputBatcher?.flush()
    const eventGeneration = state.resizeGeneration + 1
    state.resizeGeneration = eventGeneration
    // Restored hard newlines need full reserialization/replay at the new width; xterm rewraps only soft wraps.
    const widthChanged = isMobile && event.cols !== state.lastResizeCols
    if (widthChanged) {
      state.lastResizeCols = event.cols
      void sendMobileResizeRestream(
        runtime,
        ptyId,
        state.sendFrame,
        event,
        () => !state.closed && state.resizeGeneration === eventGeneration,
        mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, {
          kind: 'resized',
          displayMode: event.displayMode,
          reason: event.reason
        }),
        () => state.outputBatcher?.flush()
      )
        .then((restreamed) => {
          if (state.closed || state.resizeGeneration !== eventGeneration) {
            return
          }
          if (!restreamed) {
            sendResizedFrame(event)
          } else {
            // The restream reports no output seq, so held output may duplicate it.
            outputCredit?.recoverHeldOutput()
          }
        })
        // Even failed replay must report geometry.
        .catch(() => {
          if (state.closed || state.resizeGeneration !== eventGeneration) {
            return
          }
          sendResizedFrame(event)
        })
      return
    }
    sendResizedFrame(event)
  })

  if (isMobile) {
    const unsubscribeResize = state.unsubscribeResize
    const unsubscribeReplacement = runtime.subscribeToPtyReplacementScreen?.(ptyId, (screen) => {
      if (state.closed) {
        return
      }
      state.resizeGeneration++
      state.outputBatcher.flush()
      if (!sendProviderReplacementScreen(state.sendFrame, screen, state.displayMode)) {
        args.registration.release()
        return
      }
      outputCredit?.dropOutputCoveredBySnapshot(screen.seq)
      state.lastResizeCols = screen.cols
    })
    state.unsubscribeResize = () => {
      unsubscribeReplacement?.()
      unsubscribeResize()
    }
  }

  // Install before draining the parked viewport: applyLayout emits synchronously.
  if (
    clientId &&
    params.client &&
    state.registeredRemoteDesktopDriver &&
    state.pendingRemoteDesktopViewport
  ) {
    const viewport = state.pendingRemoteDesktopViewport
    state.pendingRemoteDesktopViewport = null
    void updateViewportForClient(
      runtime,
      ptyId,
      state.remoteDesktopSubscriptionKey,
      params.client,
      viewport,
      'desktop',
      'register',
      !supportsDesktopViewportClaims
    ).catch(() => {})
  }

  state.unsubscribeFit = !isMobile
    ? runtime.subscribeToFitOverrideChanges(ptyId, (event) => {
        const mode =
          event.mode === 'mobile-fit'
            ? event.mode
            : (runtime.getRemoteDesktopFitHold?.(ptyId, state.remoteDesktopSubscriptionKey).mode ??
              'desktop-fit')
        emit({
          type: 'fit-override-changed',
          mode,
          cols: event.cols,
          rows: event.rows
        })
      })
    : () => {}
}
