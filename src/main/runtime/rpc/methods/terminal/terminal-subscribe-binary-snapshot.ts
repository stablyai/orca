import {
  mobileSnapshotByteBudget,
  sendSnapshotFrames,
  serializeBudgetedMobileSnapshot,
  serializeStableMobileRendererSnapshot
} from './terminal-snapshot-publication'
import {
  bufferedOutputAfterSnapshot,
  isTerminalReadPayloadIncomplete,
  snapshotCoveredQueryReplay,
  trimPendingOutputCoveredBySnapshot
} from './terminal-stream-replay'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'
import { deepenHeadlessCopyToDesktopDepth } from './headless-copy-desktop-depth'
import { sendTerminalSubscribeRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import type { TerminalStreamToken } from './terminal-stream-tokens'
import { tryPublishResumedOutput } from './terminal-subscribe-binary-resume'
import { rendererReplaySuffix, waitForMobileRenderer } from './terminal-subscribe-renderer'
import type { SerializedSnapshot } from './terminal-stream-types'

export function publishTerminalSubscribeBinarySnapshot(
  args: TerminalSubscriptionArgs,
  state: TerminalSubscribeBinaryState,
  /** Set when this stream's output is credited; the client acks and later resumes under this token. */
  streamToken: TerminalStreamToken | null
): Promise<void> {
  return args.registration.publishFirstScreen(() => publishSnapshot(args, state, streamToken))
}

async function publishSnapshot(
  args: TerminalSubscriptionArgs,
  state: TerminalSubscribeBinaryState,
  streamToken: TerminalStreamToken | null
): Promise<void> {
  const {
    params,
    runtime,
    registration,
    sendBinary,
    emit,
    ptyId,
    clientId,
    isMobile,
    missingHeadlessStateBeforeMobileFit,
    rendererMountRequestedBeforePty
  } = args
  const publication = runtime.bindTerminalPublication(ptyId)
  if (isMobile && clientId) {
    await registration.addMobilePresence(ptyId, clientId, params.viewport, params.intent)
  } else if (clientId && params.viewport) {
    // Subscribe observes geometry; only explicit activity/claim may suppress the host.
    state.registeredRemoteDesktopDriver = true
    state.pendingRemoteDesktopViewport = params.viewport
  }
  if (state.closed) {
    return
  }
  // After presence: fitting the PTY to this phone first is what lets a quick tab flip land on an unchanged grid.
  if (
    params.resume &&
    publication.isCurrent() &&
    tryPublishResumedOutput(args, state, streamToken, params.resume)
  ) {
    return
  }

  // After an exit only the held model is read: renderer seeding would build a model for a dead PTY.
  const seedsFromRenderer = (): boolean =>
    missingHeadlessStateBeforeMobileFit && publication.isCurrent() && !registration.ptyExited
  // Fit first so the seed uses the phone-owned grid.
  const hydratedFromRenderer =
    seedsFromRenderer() && (await runtime.maybeHydrateHeadlessFromRenderer?.(ptyId)) === true
  if (state.closed) {
    return
  }
  // Binary subscribers render from the serialized binary snapshot frames and ignore subscribed.lines.
  let read =
    sendBinary || !publication.isCurrent() ? null : await runtime.readTerminal(params.terminal)
  // Share metadata with publication; re-read displayMode is omitted here and budgeted at its widest.
  const scrollbackFrame = { kind: 'scrollback' } as const
  let serialized = await serializeBudgetedMobileSnapshot(
    publication,
    ptyId,
    mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, scrollbackFrame)
  )
  if (state.closed) {
    return
  }
  // Missing model state, unlike blank text, means never-attached; null renderer answers fall back to mount wait even for stale host flags.
  const needsRendererScreen =
    seedsFromRenderer() && !hydratedFromRenderer && serialized?.source !== 'renderer'
  let rendererReady =
    needsRendererScreen &&
    (await runtime.serializeRendererTerminalBuffer(ptyId, { scrollbackRows: 0 })) !== null
  if (state.closed) {
    return
  }
  const mountRequested =
    needsRendererScreen &&
    !rendererReady &&
    seedsFromRenderer() &&
    (rendererMountRequestedBeforePty || runtime.requestRendererTerminalTabMount(params.terminal))
  if (mountRequested) {
    rendererReady = await waitForMobileRenderer(args, state)
    if (state.closed || registration.signal.aborted) {
      return
    }
  }
  let rendererCandidate: SerializedSnapshot = null
  if (rendererReady && seedsFromRenderer()) {
    if (!sendBinary && publication.isCurrent()) {
      read = await runtime.readTerminal(params.terminal)
    }
    rendererCandidate = await serializeStableMobileRendererSnapshot(
      runtime,
      ptyId,
      // Budget the scrollback frame actually sent below.
      mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, scrollbackFrame),
      publication.isCurrent
    )
    if (state.closed) {
      return
    }
  }
  let initialOutputOverflowed = false
  if (state.pendingOutputOverflowed) {
    rendererCandidate = null
    state.pendingOutput.splice(0)
    state.pendingOutputBytes = 0
    state.pendingOutputOverflowed = false
    if (!sendBinary && publication.isCurrent()) {
      read = await runtime.readTerminal(params.terminal)
    }
    serialized = await serializeBudgetedMobileSnapshot(
      publication,
      ptyId,
      mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, {
        kind: 'scrollback',
        displayMode: state.displayMode
      })
    )
    if (state.closed) {
      return
    }
    if (state.pendingOutputOverflowed) {
      initialOutputOverflowed = true
      state.pendingOutput.splice(0)
      state.pendingOutputBytes = 0
      state.pendingOutputOverflowed = false
    }
  }
  const current = publication.isCurrent()
  if (!current && !registration.ptyExited) {
    registration.release()
    return
  }
  let rendererSeed: { seq?: number } | null = null
  if (serialized?.source === 'renderer') {
    rendererCandidate = serialized
    serialized = null
  }
  if (rendererCandidate?.data && current) {
    const suffix = rendererReplaySuffix(
      rendererCandidate.seq,
      runtime.getPtyOutputSequence(ptyId),
      state.pendingOutput
    )
    if (suffix) {
      serialized = rendererCandidate
      if (seedsFromRenderer() && !initialOutputOverflowed) {
        runtime.replaceHeadlessTerminalFromRendererSnapshotForRecovery(
          ptyId,
          rendererCandidate,
          suffix
        )
        rendererSeed = rendererCandidate
      }
    }
  }
  const size = current ? runtime.getTerminalSize(ptyId) : null
  state.displayMode = current ? runtime.getMobileDisplayMode(ptyId) : 'auto'
  // Layout seq is the mobile stale-event high-water; undefined is fail-open (docs/mobile-terminal-layout-state-machine.md).
  const layoutSeq = current ? runtime.getLayout(ptyId)?.seq : undefined
  // Only output offsets cover buffered bytes; layout versions use a separate domain.
  let snapshotOutputSeq = serialized?.seq
  // Phones have no escape-tail field: end the image in it so the next live chunk finishes the escape.
  // An overflowed replay drops the live bytes that would complete it.
  let escapeTail =
    isMobile && !initialOutputOverflowed ? (serialized?.pendingEscapeTailAnsi ?? '') : ''
  emit({
    type: 'subscribed',
    streamId: state.streamId,
    lines: read ? read.tail : [],
    truncated:
      initialOutputOverflowed ||
      (!sendBinary && read !== null && isTerminalReadPayloadIncomplete(read)),
    cols: serialized?.cols ?? size?.cols,
    rows: serialized?.rows ?? size?.rows,
    displayMode: state.displayMode,
    seq: layoutSeq,
    ...(streamToken ? { outputAck: true, streamToken: streamToken.token } : {})
  })
  const snapshotStats = sendSnapshotFrames(state.sendFrame, {
    ...scrollbackFrame,
    // Prefer client viewport to the unsized PTY's 80x24 stopgap, which exhausted mobile resubscribe attempts (STA-3337).
    cols: serialized?.cols ?? size?.cols ?? params.viewport?.cols ?? 80,
    rows: serialized?.rows ?? size?.rows ?? params.viewport?.rows ?? 24,
    displayMode: state.displayMode,
    seq: snapshotOutputSeq,
    cwd: serialized?.cwd,
    truncated: initialOutputOverflowed,
    truncatedByByteBudget: serialized?.truncatedByByteBudget,
    oscLinks: serialized?.oscLinks,
    alternateScreen: serialized?.alternateScreen,
    terminalOwner: serialized?.terminalOwner,
    lastTitle: serialized?.lastTitle,
    data: (serialized?.data ?? '') + escapeTail
  })
  console.log('[mobile-terminal-stream] snapshot', {
    terminal: params.terminal,
    streamId: state.streamId,
    kind: 'scrollback',
    bytes: snapshotStats.bytes,
    chunks: snapshotStats.chunks,
    scrollbackRows: serialized?.scrollbackRows,
    truncatedByByteBudget: serialized?.truncatedByByteBudget === true
  })
  if (rendererSeed) {
    void deepenHeadlessCopyToDesktopDepth(
      runtime,
      ptyId,
      rendererSeed,
      () => !state.closed && publication.isCurrent()
    )
  }
  // Initial replay already rewrapped to these columns; seed resize replay gating.
  state.lastResizeCols = serialized?.cols ?? size?.cols
  let recoveryAttempts = 0
  // Pre-subscribe overflow dropped a middle segment; only a fresh model snapshot covers it.
  while (state.pendingOutputOverflowed && recoveryAttempts < 2) {
    state.pendingOutputOverflowed = false
    recoveryAttempts += 1
    const recoverySeq = await sendTerminalSubscribeRecoverySnapshot(
      args,
      state,
      'pending-output-overflow',
      publication
    )
    if (state.closed) {
      return
    }
    if (recoverySeq === undefined) {
      break
    }
    const trimmed = trimPendingOutputCoveredBySnapshot(state.pendingOutput, recoverySeq)
    state.pendingOutput = trimmed.chunks
    state.pendingOutputBytes = trimmed.bytes
    snapshotOutputSeq = recoverySeq
    escapeTail = '' // The recovery image replaced the screen that ended in this tail.
  }
  streamToken?.ledger?.anchor(initialOutputOverflowed ? undefined : snapshotOutputSeq)
  state.buffering = false
  const bufferedOutput = state.pendingOutput.splice(0)
  const queryReplayData = state.pendingQueryOverflowed
    ? ''
    : snapshotCoveredQueryReplay(
        state.pendingQuerySequences,
        initialOutputOverflowed ? Infinity : snapshotOutputSeq,
        escapeTail
      )
  if (queryReplayData) {
    // Snapshots omit queries but trim their live chunks by seq; replay the post-snapshot query for one mobile response.
    state.outputBatcher.push(queryReplayData)
  }
  if (!initialOutputOverflowed) {
    for (const item of bufferedOutput) {
      const output = bufferedOutputAfterSnapshot(
        item,
        snapshotOutputSeq,
        state.pendingQuerySequences,
        escapeTail
      )
      if (output) {
        state.outputBatcher.push(output.data, output.meta)
      }
    }
  }
  state.pendingOutputBytes = 0
  state.outputBatcher.flush()
}
