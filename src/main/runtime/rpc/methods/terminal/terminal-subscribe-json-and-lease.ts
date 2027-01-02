import { createTerminalOutputBatcher } from './terminal-output-batcher'
import type { TerminalOutputBatcher } from './terminal-output-batcher'
import { isTerminalReadPayloadIncomplete } from './terminal-stream-replay'
import { serializeBudgetedMobileSnapshot } from './terminal-snapshot-publication'
import { updateViewportForClient } from './terminal-viewport-update'
import type { TerminalSubscriptionArgs } from './terminal-subscribe-types'
import { allocateTerminalSubscriptionStreamId } from './terminal-subscription-stream-id'

export async function runTerminalLeaseSubscription(args: TerminalSubscriptionArgs): Promise<void> {
  const { registration, emit, ptyId, clientId } = args
  if (!clientId) {
    return
  }
  let resolveStream = (): void => {}
  const streamClosed = new Promise<void>((resolve) => {
    resolveStream = resolve
  })
  registration.setTeardown(resolveStream)
  // Chat needs input-floor ACK without duplicate output or a view; its cached viewport must never phone-fit the PTY.
  await registration.addMobilePresence(ptyId, clientId, undefined)
  if (registration.released) {
    return
  }
  emit({ type: 'subscribed', streamId: null, lines: [], truncated: false })
  await streamClosed
}

export async function runTerminalJsonSubscription(args: TerminalSubscriptionArgs): Promise<void> {
  const { params, runtime, registration, emit, ptyId, clientId, supportsDesktopViewportClaims } =
    args
  // Unregister only the floor this subscription took.
  let registeredRemoteDesktopDriver = false
  const remoteDesktopSubscriptionKey = `json:${allocateTerminalSubscriptionStreamId()}`
  let outputBatcher: TerminalOutputBatcher | null = null
  let unsubscribeData = (): void => {}
  let unsubscribeFit = (): void => {}
  let resolveStream = (): void => {}
  const streamClosed = new Promise<void>((resolve) => {
    resolveStream = resolve
  })
  registration.setTeardown(() => {
    outputBatcher?.flush()
    outputBatcher?.dispose()
    unsubscribeData()
    unsubscribeFit()
    if (registeredRemoteDesktopDriver && clientId) {
      runtime.parts.views.unregisterRemoteDesktopViewer(ptyId, remoteDesktopSubscriptionKey)
    }
    resolveStream()
  })
  if (clientId && params.client && params.viewport) {
    registeredRemoteDesktopDriver = true
    await updateViewportForClient(
      runtime,
      ptyId,
      remoteDesktopSubscriptionKey,
      params.client,
      params.viewport,
      'desktop',
      'register',
      !supportsDesktopViewportClaims
    )
  }
  if (registration.released) {
    return
  }
  const read = await runtime.parts.queries.readTerminal(params.terminal)
  const serialized = await serializeBudgetedMobileSnapshot(runtime.parts.screens, ptyId)
  if (registration.released) {
    return
  }
  const size = runtime.parts.ptyHost.getTerminalSize(ptyId)
  const displayMode = runtime.parts.views.getMobileDisplayMode(ptyId)
  const seq = runtime.parts.views.getLayout(ptyId)?.seq
  emit({
    type: 'scrollback',
    lines: read.tail,
    truncated: isTerminalReadPayloadIncomplete(read),
    serialized: serialized?.data,
    oscLinks: serialized?.oscLinks,
    cwd: serialized?.cwd,
    // Unsized empty snapshots must report the upcoming fit dimensions or mobile rearms its fit loop (STA-3337).
    cols: serialized?.cols ?? size?.cols ?? params.viewport?.cols,
    rows: serialized?.rows ?? size?.rows ?? params.viewport?.rows,
    displayMode,
    seq,
    // An attached terminal restores the keyboard mode the program already set.
    ...(serialized?.kittyKeyboardFlags !== undefined
      ? { kittyKeyboardFlags: serialized.kittyKeyboardFlags }
      : {})
  })
  outputBatcher = createTerminalOutputBatcher((chunk) => {
    emit({ type: 'data', chunk })
  })
  const unsubscribeStreamData = runtime.parts.output.subscribeToTerminalData(ptyId, (data) => {
    outputBatcher?.push(data)
  })
  // JSON streams may feed xterm; register a view because withholding model replies is safer than duplicate replies.
  const releaseViewSubscriber = runtime.parts.views.registerRemoteTerminalViewSubscriber(
    ptyId,
    undefined,
    undefined,
    false,
    args.viewer
  )
  unsubscribeData = () => {
    releaseViewSubscriber()
    unsubscribeStreamData()
  }
  unsubscribeFit = runtime.parts.views.subscribeToFitOverrideChanges(ptyId, (event) => {
    outputBatcher?.flush()
    const mode =
      event.mode === 'mobile-fit'
        ? event.mode
        : (runtime.parts.views.getRemoteDesktopFitHold(ptyId, remoteDesktopSubscriptionKey).mode ??
          'desktop-fit')
    emit({
      type: 'fit-override-changed',
      mode,
      cols: event.cols,
      rows: event.rows
    })
  })
  await streamClosed
}
