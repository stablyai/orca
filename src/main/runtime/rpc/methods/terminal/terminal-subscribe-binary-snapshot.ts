import { loadHeadlessEmulator } from '../../../../daemon/emulation/headless-emulator-loader'
import {
  mobileSnapshotByteBudget,
  sendSnapshotFrames,
  serializeBudgetedMobileSnapshot,
  serializeStableMobileRendererSnapshot
} from './terminal-snapshot-publication'
import {
  bufferedOutputAfterSnapshot,
  getOutputAfterSnapshotSeq,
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
import type { TerminalOutputChunk } from './terminal-stream-types'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import { CoveredOutputSignals } from '#shared/terminal/output/terminal-covered-output-signals'
import { tryPublishResumedOutput } from './terminal-subscribe-binary-resume'
import { startRendererMountWait } from './terminal-subscribe-binary-live'

const MOBILE_RENDERER_MOUNT_READY_TIMEOUT_MS = 3_000
const CANCEL = '\x18'

/** Takes the queries that an image covered; `rest` is the output past it. */
function takeQueriesBehindImage(
  state: TerminalSubscribeBinaryState,
  chunks: readonly TerminalOutputChunk[],
  imageSeq: number | undefined,
  escapeTail: string,
  queriesThroughSeq = imageSeq
): { replay: string; rest: { data: string; meta?: TerminalOutputMeta }[] } {
  const queries = state.pendingQuerySequences.splice(0)
  // Snapshots omit queries but trim their live chunks by seq; replay the post-snapshot query for one mobile response.
  const replay = state.pendingQueryOverflowed
    ? ''
    : snapshotCoveredQueryReplay(queries, queriesThroughSeq, escapeTail)
  // The limit is for one batch: too many queries behind this image must not silence later ones.
  state.pendingQueryOverflowed = false
  return {
    replay,
    rest: chunks.flatMap(
      (chunk) => bufferedOutputAfterSnapshot(chunk, imageSeq, queries, escapeTail) ?? []
    )
  }
}

/** Sends live output, without the part that the first image already shows. */
export function pushLiveOutput(
  state: TerminalSubscribeBinaryState,
  numbering: number,
  chunk: TerminalOutputChunk
): void {
  const image = state.firstImage
  const { seq, rawLength, transformed, cwd } = chunk.meta ?? {}
  if (image && rawLength === 0 && chunk.data) {
    // The daemon's copy of a query that it had to drop is not in the image.
    state.outputBatcher.push(chunk.data, chunk.meta)
    return
  }
  const startSeq = (seq ?? 0) - (rawLength ?? chunk.data.length)
  if (
    !image ||
    image.numbering !== numbering ||
    typeof seq !== 'number' ||
    startSeq > image.seq ||
    // Rewritten output has no positions to cut at.
    (transformed && startSeq < image.seq && seq > image.seq)
  ) {
    state.firstImage = null
    state.outputBatcher.push(chunk.data, chunk.meta)
    return
  }
  const covered = seq <= image.seq ? chunk.data : chunk.data.slice(0, image.seq - startSeq)
  // Rewritten output can be empty and still have a position.
  if (covered || startSeq < image.seq) {
    let output = ''
    let readTo = 0
    let queries = ''
    for (const query of state.pendingQueryOverflowed ? [] : state.pendingQuerySequences) {
      if (query.endSeq <= image.seq) {
        const end = Math.max(readTo, query.endSeq - startSeq)
        output += image.signals.read(covered.slice(readTo, end)) + query.data
        queries += query.data
        readTo = end
      }
    }
    output += image.signals.read(covered.slice(readTo))
    const escapeTail = image.signals.openSequence || image.escapeTail
    const { replay, rest } = takeQueriesBehindImage(state, [chunk], image.seq, escapeTail)
    output += replay.slice(queries.length)
    if (output) {
      state.outputBatcher.push(
        `${image.escapeTail ? CANCEL : ''}${output}`,
        cwd === undefined ? undefined : { cwd }
      )
    }
    image.hasLateOutput = true
    if (rest.length === 0) {
      return
    }
    ;[chunk] = rest.map((output) => ({ ...output, bytes: 0 }))
  }
  state.firstImage = null
  const escapeTail = image.signals.openSequence || image.escapeTail
  if (image.hasLateOutput) {
    if (escapeTail) {
      state.outputBatcher.push(`${CANCEL}${escapeTail}`)
    }
  } else if (image.escapeTail && !image.isEscapeTailSent) {
    state.outputBatcher.push(image.escapeTail)
  }
  state.outputBatcher.push(chunk.data, chunk.meta)
}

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
  const { signal } = registration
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
  if (params.resume && tryPublishResumedOutput(args, state, streamToken, params.resume)) {
    return
  }

  // After an exit only the held model is read: renderer seeding would build a model for a dead PTY.
  const needsRenderer = (): boolean =>
    missingHeadlessStateBeforeMobileFit && !registration.ptyExited
  if (needsRenderer()) {
    // Provider and renderer screens remain usable without a local model.
    state.canSeedHeadlessFromRenderer = !!(await loadHeadlessEmulator().catch(() => null))
    if (state.closed) {
      return
    }
  }
  // Fit first so the seed uses the phone-owned grid.
  const hydratedFromRenderer =
    state.canSeedHeadlessFromRenderer &&
    needsRenderer() &&
    (await runtime.parts.screens.maybeHydrateHeadlessFromRenderer(ptyId)) === true
  if (state.closed) {
    return
  }
  // Binary subscribers render from the serialized binary snapshot frames and ignore subscribed.lines.
  const numbering = runtime.parts.output.outputSequences.numberingOf(ptyId)
  let read = sendBinary ? null : await runtime.parts.queries.readTerminal(params.terminal)
  // Share metadata with publication; re-read displayMode is omitted here and budgeted at its widest.
  const scrollbackFrame = { kind: 'scrollback' } as const
  let serialized = await serializeBudgetedMobileSnapshot(
    runtime.parts.screens,
    ptyId,
    mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, scrollbackFrame)
  )
  if (state.closed) {
    return
  }
  // Missing model state, unlike blank text, means never-attached; null renderer answers fall back to mount wait even for stale host flags.
  const needsRendererScreen =
    needsRenderer() && !hydratedFromRenderer && serialized?.source !== 'renderer'
  let rendererReady =
    needsRendererScreen &&
    (await runtime.parts.screens.serializeRendererTerminalBuffer(ptyId, { scrollbackRows: 0 })) !==
      null
  if (state.closed) {
    return
  }
  const mountRequested =
    needsRendererScreen &&
    !rendererReady &&
    (rendererMountRequestedBeforePty ||
      runtime.parts.screens.rendererTerminalSerializer.requestTabMount(params.terminal))
  if (mountRequested) {
    const rendererReadyPromise = startRendererMountWait(args, state)
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null
    const initialDeadline = new Promise<boolean>((resolve) => {
      deadlineTimer = setTimeout(() => resolve(false), MOBILE_RENDERER_MOUNT_READY_TIMEOUT_MS)
      if (typeof deadlineTimer.unref === 'function') {
        deadlineTimer.unref()
      }
    })
    rendererReady = await Promise.race([rendererReadyPromise, initialDeadline])
    if (deadlineTimer) {
      clearTimeout(deadlineTimer)
    }
    if (state.closed || signal.aborted) {
      return
    }
    if (!rendererReady) {
      // Observe after the bounded initial response too, so an idle PTY can recover without output.
      state.lateRendererReadyPromise = rendererReadyPromise
    }
  }
  let rendererSeed: { seq?: number } | null = null
  if (rendererReady && needsRenderer()) {
    if (!sendBinary) {
      read = await runtime.parts.queries.readTerminal(params.terminal)
    }
    const stableRendererSnapshot = await serializeStableMobileRendererSnapshot(
      runtime,
      ptyId,
      // Budget the scrollback frame actually sent below.
      mobileSnapshotByteBudget(params.snapshotByteBudget, state.streamId, scrollbackFrame)
    )
    if (state.closed) {
      return
    }
    // Blank may mean unhydrated; seq-less snapshots are safe only with no pending bytes that replay could duplicate.
    if (
      stableRendererSnapshot?.data.length &&
      (typeof stableRendererSnapshot.seq === 'number' || state.pendingOutput.length === 0)
    ) {
      serialized = stableRendererSnapshot
      // The PTY may have exited during the awaits: the phone still gets this screen, but a seed would outlive the PTY.
      if (state.canSeedHeadlessFromRenderer && needsRenderer()) {
        const trailingOutput = state.pendingOutput.flatMap((item) => {
          const output = getOutputAfterSnapshotSeq(item, stableRendererSnapshot.seq)
          const seq = item.meta?.seq
          return output && typeof seq === 'number' ? [{ data: output.data, seq }] : []
        })
        runtime.parts.screens.headlessTerminalRecovery.replaceFromRendererSnapshot(
          ptyId,
          stableRendererSnapshot,
          trailingOutput
        )
        rendererSeed = stableRendererSnapshot
      }
    }
  }
  let initialOutputOverflowed = false
  if (state.pendingOutputOverflowed) {
    state.pendingOutput.splice(0)
    state.pendingOutputBytes = 0
    state.pendingOutputOverflowed = false
    if (!sendBinary) {
      read = await runtime.parts.queries.readTerminal(params.terminal)
    }
    serialized = await serializeBudgetedMobileSnapshot(
      runtime.parts.screens,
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
  const size = runtime.parts.ptyHost.getTerminalSize(ptyId)
  state.displayMode = runtime.parts.views.getMobileDisplayMode(ptyId)
  // Layout seq is the mobile stale-event high-water; undefined is fail-open.
  const layoutSeq = runtime.parts.views.getLayout(ptyId)?.seq
  // Only output offsets cover buffered bytes; layout versions use a separate domain.
  let snapshotOutputSeq = serialized?.seq
  // Phones have no escape-tail field: end the image in it so the next live chunk finishes the escape.
  // An overflowed replay drops the live bytes that would complete it.
  let imageEscapeTail = serialized?.pendingEscapeTailAnsi ?? ''
  let escapeTail = isMobile && !initialOutputOverflowed ? imageEscapeTail : ''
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
    void deepenHeadlessCopyToDesktopDepth(runtime, ptyId, rendererSeed, () => !state.closed)
  }
  // Initial replay already rewrapped to these columns; seed resize replay gating.
  state.lastResizeCols = serialized?.cols ?? size?.cols
  let recoveryAttempts = 0
  // Pre-subscribe overflow dropped a middle segment; only a fresh model snapshot covers it.
  while (state.pendingOutputOverflowed && recoveryAttempts < 2) {
    state.pendingOutputOverflowed = false
    recoveryAttempts += 1
    const recovery = await sendTerminalSubscribeRecoverySnapshot(
      args,
      state,
      'pending-output-overflow'
    )
    if (state.closed) {
      return
    }
    if (!recovery) {
      break
    }
    const trimmed = trimPendingOutputCoveredBySnapshot(state.pendingOutput, recovery.seq)
    state.pendingOutput = trimmed.chunks
    state.pendingOutputBytes = trimmed.bytes
    snapshotOutputSeq = recovery.seq
    escapeTail = '' // The recovery image replaced the screen that ended in this tail.
    imageEscapeTail = recovery.escapeTail ?? ''
  }
  streamToken?.ledger?.anchor(initialOutputOverflowed ? undefined : snapshotOutputSeq, escapeTail)
  state.buffering = false
  const bufferedOutput = state.pendingOutput.splice(0)
  const { replay, rest } = takeQueriesBehindImage(
    state,
    initialOutputOverflowed ? [] : bufferedOutput,
    snapshotOutputSeq,
    escapeTail,
    initialOutputOverflowed ? Infinity : snapshotOutputSeq
  )
  if (replay) {
    // CAN keeps the image's partial escape from swallowing them; the tail then re-arms it for the live suffix.
    state.outputBatcher.push(escapeTail ? `${CANCEL}${replay}${escapeTail}` : replay)
  }
  for (const output of rest) {
    state.outputBatcher.push(output.data, output.meta)
  }
  state.firstImage =
    typeof snapshotOutputSeq === 'number'
      ? {
          seq: snapshotOutputSeq,
          escapeTail: escapeTail || imageEscapeTail,
          isEscapeTailSent: escapeTail !== '',
          numbering,
          signals: new CoveredOutputSignals(runtime.parts.output.escapeTails.tailOf(ptyId))
        }
      : null
  state.pendingOutputBytes = 0
  state.outputBatcher.flush()
}
