import { isTerminalOscLinkRanges } from '../../../../../src/shared/terminal/links/terminal-osc-link-ranges'
import type { createMobileTerminalStreamLifetime } from './mobile-terminal-stream-subscribe'
import {
  readTerminalViewportDims,
  runTerminalViewportFitPass
} from './mobile-terminal-viewport-resubscribe'
import { updateTerminalCwdFromStreamEvent } from './terminal-stream-cwd'
import type { createTerminalStreamResumeCursor } from './terminal-stream-resume'
import type { createPreferredPhoneModeReasserter } from '../pane-layout/terminal-preferred-display-mode'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'

type Foundation = MobileSessionTerminalSubscriptionFoundationModel
type Viewport = NonNullable<Foundation['viewportRef']['current']>

export type SnapshotEventContext = {
  handle: string
  seq: number
  snapshotStreamIdRef: { current: unknown }
  sentViewport: Viewport | null | undefined
  viewportRef: Foundation['viewportRef']
  viewportMeasuredRef: Foundation['viewportMeasuredRef']
  terminalFrameRef: Foundation['terminalFrameRef']
  terminalCwdRef: Foundation['terminalCwdRef']
  initializedHandlesRef: Foundation['initializedHandlesRef']
  subscribeSeqRef: Foundation['subscribeSeqRef']
  terminalUnsubsRef: Foundation['terminalUnsubsRef']
  viewportResubscribeBudgetRef: Foundation['viewportResubscribeBudgetRef']
  diagnostics: Foundation['terminalDiagnosticsRef']['current']
  resume: ReturnType<typeof createTerminalStreamResumeCursor>
  lifetime: ReturnType<typeof createMobileTerminalStreamLifetime>
  preferredMode: ReturnType<typeof createPreferredPhoneModeReasserter>
  getTerminalRef: Foundation['getTerminalRef']
  unsubscribeTerminal: Foundation['unsubscribeTerminal']
  subscribeToTerminal: (handle: string) => boolean
  scheduleDelayedAction: Foundation['scheduleDelayedAction']
  showToast: Foundation['showToast']
}

export function handleTerminalScrollbackEvent(
  ctx: SnapshotEventContext,
  data: Record<string, unknown>,
  eventSeq: number | null
): void {
  const { handle, seq } = ctx
  ctx.diagnostics.streamScrollback(handle, seq, eventSeq, data)
  if (
    data.streamId === ctx.snapshotStreamIdRef.current &&
    ctx.initializedHandlesRef.current.has(handle)
  ) {
    return
  }
  updateTerminalCwdFromStreamEvent(handle, data, ctx.terminalCwdRef.current)
  const { hostCols, hostRows } = readTerminalViewportDims(data)
  // Keep absent dimensions unknown; invented 80x24 can never match phone size and causes a refit loop.
  const cols = hostCols ?? ctx.viewportRef.current?.cols ?? 80
  const rows = hostRows ?? ctx.viewportRef.current?.rows ?? 24
  const initialData = typeof data.serialized === 'string' ? data.serialized : ''
  const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
  const ref = ctx.getTerminalRef(handle)
  // Mark initialized only after init reaches the WebView or later snapshots are discarded while it stays blank.
  if (!ref) {
    console.log('[fit][session] scrollback DROPPED — no terminal ref', {
      handle: handle.slice(-8),
      cols,
      rows
    })
    return
  }
  ref.init({
    cols,
    rows,
    initialData,
    preserveScroll: true,
    oscLinks,
    kittyFlags: data.kittyKeyboardFlags,
    frame: ctx.terminalFrameRef.current
  })
  ctx.initializedHandlesRef.current.add(handle)
  ctx.snapshotStreamIdRef.current = data.streamId
  ctx.resume.snapshotApplied(data.streamId)
  const reassertedPhoneMode = ctx.preferredMode.adoptInitial(data.displayMode)
  // Refit after DOM settles because init can see transient scrollWidth.
  ctx.lifetime.scheduleSettledFit(ref)
  // Measure viewport-less subscriptions after init, then retry within the bounded per-handle budget.
  if (!reassertedPhoneMode) {
    runTerminalViewportFitPass({
      handle,
      seq,
      hostCols,
      hostRows,
      displayMode: typeof data.displayMode === 'string' ? data.displayMode : null,
      sentViewport: ctx.sentViewport ?? null,
      budget: ctx.viewportResubscribeBudgetRef.current,
      diagnostics: ctx.diagnostics,
      viewportRef: ctx.viewportRef,
      viewportMeasuredRef: ctx.viewportMeasuredRef,
      subscribeSeqRef: ctx.subscribeSeqRef,
      terminalUnsubsRef: ctx.terminalUnsubsRef,
      terminalFrameRef: ctx.terminalFrameRef,
      getTerminalRef: ctx.getTerminalRef,
      unsubscribeTerminal: ctx.unsubscribeTerminal,
      subscribeToTerminal: ctx.subscribeToTerminal,
      scheduleDelayedAction: ctx.scheduleDelayedAction,
      showToast: ctx.showToast
    })
  }
}

export function handleTerminalResizedEvent(
  ctx: SnapshotEventContext,
  data: Record<string, unknown>,
  eventSeq: number | null
): void {
  const { handle, seq } = ctx
  updateTerminalCwdFromStreamEvent(handle, data, ctx.terminalCwdRef.current)
  // Width reflow needs full-buffer reinit; geometry-only events just resize.
  const viewport = ctx.viewportMeasuredRef.current ? ctx.viewportRef.current : null
  const [cols, rows] = ctx.viewportResubscribeBudgetRef.current.observeResize(
    handle,
    data,
    viewport
  )
  const serialized = typeof data.serialized === 'string' ? data.serialized : null
  ctx.diagnostics.streamResized(handle, seq, eventSeq, data, ctx.getTerminalRef(handle) != null)
  const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
  if (serialized != null) {
    ctx.resume.invalidate()
    ctx.getTerminalRef(handle)?.init({
      cols,
      rows,
      initialData: serialized,
      preserveScroll: true,
      oscLinks,
      kittyFlags: data.kittyKeyboardFlags,
      frame: ctx.terminalFrameRef.current
    })
  } else {
    ctx.getTerminalRef(handle)?.resize(cols, rows, ctx.terminalFrameRef.current)
  }
  ctx.preferredMode.adoptResized(data.displayMode)
  ctx.lifetime.scheduleSettledFit(ctx.getTerminalRef(handle))
}
