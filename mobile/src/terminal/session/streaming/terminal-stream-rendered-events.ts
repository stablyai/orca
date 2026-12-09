import type { RefObject } from 'react'
import { isTerminalOscLinkRanges } from '../../../../../src/shared/terminal/links/terminal-osc-link-ranges'
import type { MobileTerminalDiagnostics } from '../mobile-terminal-diagnostics'
import * as terminalOutput from '../../output-flow/terminal-output-ack'
import type { TerminalOutputAck } from '../../output-flow/terminal-output-ack'
import type { TerminalForegroundRecoveryCoordinator } from '../../webview/terminal-foreground-recovery'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import type { TerminalFrame } from '../../webview/terminal-webview-messages'
import type {
  createMobileTerminalStreamLifetime,
  MobileTerminalSubscribeOptions
} from './mobile-terminal-stream-subscribe'
import {
  readTerminalViewportDims,
  runTerminalViewportFitPass,
  type TerminalViewportResubscribeBudget
} from './mobile-terminal-viewport-resubscribe'
import {
  applyTerminalSnapshotWithGenerationCommit,
  completeTerminalReplayBarrierAfterWrites,
  type TerminalStreamResumeCursor
} from './terminal-stream-commit'
import { updateTerminalCwdFromStreamEvent } from './terminal-stream-cwd'

export function handleRenderedTerminalStreamEvent(args: {
  handle: string
  seq: number
  eventSeq: number | null
  data: Record<string, unknown>
  snapshotStreamId: unknown
  setSnapshotStreamId: (streamId: unknown) => void
  sentViewport: { cols: number; rows: number } | undefined
  viewportRef: RefObject<{ cols: number; rows: number } | null>
  viewportMeasuredRef: RefObject<boolean>
  terminalFrameRef: RefObject<TerminalFrame | null>
  terminalCwd: Map<string, string>
  initializedHandles: Set<string>
  subscribeSeqRef: RefObject<Map<string, number>>
  terminalUnsubsRef: RefObject<Map<string, () => void>>
  viewportResubscribeBudget: TerminalViewportResubscribeBudget
  diagnostics: MobileTerminalDiagnostics
  connState?: string | null
  resume: TerminalStreamResumeCursor
  recoveryCoordinator?: TerminalForegroundRecoveryCoordinator
  outputAck: TerminalOutputAck
  lifetime: ReturnType<typeof createMobileTerminalStreamLifetime>
  adoptDisplayMode: (mode: unknown) => void
  getTerminalRef: (handle: string) => TerminalWebViewHandle | undefined
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string, options?: MobileTerminalSubscribeOptions) => boolean
  scheduleDelayedAction: (fn: () => void, ms: number) => void
  showToast: (message: string, durationMs?: number) => void
}): void {
  const {
    adoptDisplayMode,
    connState,
    data,
    diagnostics,
    eventSeq,
    getTerminalRef,
    handle,
    initializedHandles,
    lifetime,
    outputAck,
    recoveryCoordinator,
    resume,
    scheduleDelayedAction,
    sentViewport,
    seq,
    setSnapshotStreamId,
    showToast,
    snapshotStreamId,
    subscribeSeqRef,
    subscribeToTerminal,
    terminalCwd,
    terminalFrameRef,
    terminalUnsubsRef,
    unsubscribeTerminal,
    viewportMeasuredRef,
    viewportRef,
    viewportResubscribeBudget
  } = args

  if (data.type === 'scrollback') {
    diagnostics.streamScrollback(handle, seq, eventSeq, data)
    if (data.streamId === snapshotStreamId && initializedHandles.has(handle)) {
      return
    }
    updateTerminalCwdFromStreamEvent(handle, data, terminalCwd)
    const { hostCols, hostRows } = readTerminalViewportDims(data)
    const cols = hostCols ?? viewportRef.current?.cols ?? 80
    const rows = hostRows ?? viewportRef.current?.rows ?? 24
    const initialData = typeof data.serialized === 'string' ? data.serialized : ''
    const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
    const ref = getTerminalRef(handle)
    if (!ref) {
      console.log('[fit][session] scrollback DROPPED — no terminal ref', {
        handle: handle.slice(-8),
        cols,
        rows
      })
      return
    }
    setSnapshotStreamId(data.streamId)
    adoptDisplayMode(data.displayMode)
    applyTerminalSnapshotWithGenerationCommit({
      handle,
      seq,
      streamId: data.streamId,
      cols,
      rows,
      initialData,
      preserveScroll: true,
      oscLinks,
      kittyFlags: data.kittyKeyboardFlags,
      frame: terminalFrameRef.current,
      ref,
      resume,
      recoveryCoordinator,
      diagnostics,
      connState,
      isStreamCurrent: lifetime.isCurrent,
      onCommitted: () => initializedHandles.add(handle),
      onAborted: () => initializedHandles.delete(handle)
    })
    initializedHandles.add(handle)
    lifetime.scheduleSettledFit(ref)
    runTerminalViewportFitPass({
      handle,
      seq,
      hostCols,
      hostRows,
      displayMode: typeof data.displayMode === 'string' ? data.displayMode : null,
      sentViewport: sentViewport ?? null,
      budget: viewportResubscribeBudget,
      diagnostics,
      viewportRef,
      viewportMeasuredRef,
      subscribeSeqRef,
      terminalUnsubsRef,
      terminalFrameRef,
      getTerminalRef: (targetHandle) => (targetHandle ? getTerminalRef(targetHandle) : undefined),
      unsubscribeTerminal,
      subscribeToTerminal,
      scheduleDelayedAction,
      showToast
    })
    return
  }

  if (data.type === 'metadata') {
    updateTerminalCwdFromStreamEvent(handle, data, terminalCwd)
    if (data.replayEnd === true) {
      completeTerminalReplayBarrierAfterWrites({
        handle,
        seq,
        streamId: data.streamId,
        replayedUnits: typeof data.replayedUnits === 'number' ? data.replayedUnits : null,
        covered: false,
        terminal: getTerminalRef(handle),
        resume,
        recoveryCoordinator,
        diagnostics,
        connState,
        isStreamCurrent: lifetime.isCurrent
      })
    }
    return
  }

  if (data.type === 'data') {
    updateTerminalCwdFromStreamEvent(handle, data, terminalCwd)
    const targetRef = getTerminalRef(handle)
    resume.output(data, targetRef !== undefined)
    terminalOutput.writeTerminalStreamOutput({
      handle,
      chunk: data.chunk as string,
      terminal: targetRef,
      initialized: initializedHandles.has(handle),
      settle: outputAck.owe(data),
      onParseSettled: (status) => {
        if (status === 'aborted' && lifetime.isCurrent()) {
          resume.invalidate()
        }
      }
    })
    return
  }

  if (data.type === 'resized') {
    updateTerminalCwdFromStreamEvent(handle, data, terminalCwd)
    const viewport = viewportMeasuredRef.current ? viewportRef.current : null
    const [cols, rows] = viewportResubscribeBudget.observeResize(handle, data, viewport)
    const serialized = typeof data.serialized === 'string' ? data.serialized : null
    const targetRef = getTerminalRef(handle)
    diagnostics.streamResized(handle, seq, eventSeq, data, targetRef != null)
    const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
    if (serialized != null) {
      resume.invalidate()
      if (targetRef) {
        applyTerminalSnapshotWithGenerationCommit({
          handle,
          seq,
          streamId: data.streamId,
          cols,
          rows,
          initialData: serialized,
          preserveScroll: true,
          oscLinks,
          kittyFlags: data.kittyKeyboardFlags,
          frame: terminalFrameRef.current,
          ref: targetRef,
          resume,
          recoveryCoordinator,
          diagnostics,
          connState,
          isStreamCurrent: lifetime.isCurrent,
          onAborted: () => initializedHandles.delete(handle)
        })
      }
    } else {
      targetRef?.resize(cols, rows, terminalFrameRef.current)
    }
    adoptDisplayMode(data.displayMode)
    lifetime.scheduleSettledFit(targetRef)
  }
}
