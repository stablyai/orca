import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { recordAgentHibernationPaneOutput } from '@/lib/agent-session/hibernation/agent-hibernation-output-activity'
import { observeTerminalBracketedPasteModeOutput } from '../../input/paste/terminal-bracketed-paste'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import { sendTerminalOscColorQueryReplies } from '../../emulation/terminal-capability-replies'
import {
  cutsAtGround,
  isDropSentinelMeta
} from '../../pty-transport/delivery/terminal-stream-position'

import {
  placeEarlyAttachOutput,
  type EarlyAttachOutput
} from '#shared/terminal/pty/lifecycle/early-attach-output'
import { shouldWritePtyOutputForeground } from './foreground-output-visibility'
import { hasHiddenGraphicsOutputGap } from './hidden-graphics-delivery'
import {
  writeQueriesToXterm,
  type HiddenStartupRendererQueryWrite
} from './hidden-startup-renderer-query-write'
import { registerE2eTerminalPtyDataInjection } from '../instrumentation/e2e-terminal-pty-harness'

import { answerQueriesOf, holdAnswered } from '../output-restore/answered-queries'
import { settleShownPart } from '../output-restore/hidden-output-restore-drain'
import { noteOutputLostAgain } from '../output-restore/hidden-output-flood-repaint'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type {
  PaneStreamAdmission,
  PaneSessionBase,
  HiddenRestoreProgress
} from '../pane-session-field-groups'
import type { PaneCapabilityReplies } from '../emulation/pane-capability-replies'
import type { HiddenOutputRestoreChunk } from '../output-restore/hidden-output-restore-chunk'
import type { RestoredSnapshotReconciliation } from '../output-restore/restored-snapshot-baseline'

export type LiveDataCallback = {
  unregisterE2ePtyDataInjection: () => void
  dataCallback: (data: string, meta?: PtyDataMeta, streamGeneration?: number) => void
  /** Set while the painted snapshot may be followed by output in the old numbering. */
  earlyOutput: (EarlyAttachOutput & { streamGeneration: number }) | null
}

type LiveDataCallbackSession = PaneSessionBase &
  PaneStreamAdmission &
  HiddenRestoreProgress &
  HiddenStartupRendererQueryWrite &
  LiveDataCallback &
  PaneCapabilityReplies &
  HiddenOutputRestoreChunk &
  Pick<
    ConnectPanePtySession,
    | 'admitRecoveryBytes'
    | 'reattachDeferral'
    | 'replayPayloadGeneration'
    | 'hasReceivedPtyOutput'
    | 'agentCompletionCoordinator'
    | 'observeStartupDraftPasteReadiness'
    | 'resetHiddenOutputRestoreIfPtyChanged'
    | 'observeLiveMode2031Chunk'
    | 'isForegroundRestoreBackpressureContext'
    | 'noteHiddenOutputRestoreFloodBackpressure'
    | 'hiddenRestoreBudget'
    | 'hiddenRestoreQueue'
    | 'markHiddenOutputRestoreAfterGap'
    | 'mainSideEffectAuthority'
    | 'observeTerminalGitHubPRLink'
    | 'commandLifecycle'
    | 'commandCodeOutputStatusDetector'
    | 'codexBackfillErrorDetector'
    | 'reportError'
    | 'syncHiddenRendererPtyDelivery'
    | 'restoredSnapshot'
    | 'restoreFlood'
    | 'schedulePendingStartupCommandDelivery'
    | 'shouldAnswerPaneOscColorQueries'
    | 'requestHiddenOutputRestoreIfNeeded'
  >

function isStandIn(meta: PtyDataMeta | undefined): meta is PtyDataMeta {
  return meta?.coveredOutput !== undefined && meta.seq === undefined
}

function newerImageShowsAll(meta: PtyDataMeta): boolean {
  return meta.seq !== undefined && meta.seq <= (meta.coveredThroughSeq ?? 0)
}

/** What a held chunk adds to the image that arrived after it, or null when nothing needs cutting. */
function cutToOutputAfterNewerImage(
  session: LiveDataCallbackSession,
  data: string,
  meta: PtyDataMeta | undefined,
  pushedImageEnd: number | undefined
): { data: string; meta: PtyDataMeta } | null {
  const coveredThroughSeq = meta?.coveredThroughSeq ?? pushedImageEnd
  if (meta === undefined || coveredThroughSeq === undefined) {
    return null
  }
  const held = { data, ...meta, coveredThroughSeq }
  const uncovered = session.getChunkAfterSnapshot(held, undefined)
  // Whole, as the image ends inside its first character; or it has no place to cut at.
  const isWhole = uncovered?.data === data && uncovered.delivered === held
  if (uncovered === null || (isWhole && pushedImageEnd === undefined)) {
    return null
  }
  settleShownPart(session, held)
  const { data: newer, delivered } = uncovered
  const { data: _data, coveredThroughSeq: _covered, ...rest } = delivered
  const rawLength = newer ? (rest.rawLength ?? newer.length) : 0
  // Nothing to draw can still be more output, such as a status report.
  const doneThroughSeq = newer ? coveredThroughSeq : Math.max(coveredThroughSeq, meta.seq ?? 0)
  session.restoredSnapshot.advanceTo(doneThroughSeq)
  if (meta.seq !== undefined) {
    session.restoredSnapshot.noteCoveredArrival(session.transport.getPtyId(), meta.seq - rawLength)
  }
  // The rest continues the image exactly, so it is a whole delivery and not a cut one.
  return {
    data: newer,
    meta: { ...rest, rawLength, midEscape: undefined, background: meta.background }
  }
}

export function bindLiveDataCallback(session: LiveDataCallbackSession): void {
  session.earlyOutput = null
  session.dataCallback = (
    data: string,
    meta?: PtyDataMeta,
    streamGeneration = session.transportStreamGeneration
  ): void => {
    if (streamGeneration !== session.transportStreamGeneration) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (meta && !meta.isNoted) {
      session.unwrittenOutput.noteArrival(ptyId, streamGeneration, data, meta)
      meta = { ...meta, isNoted: true, arrivedSeq: session.unwrittenOutput.arrivedSeq }
    }
    if (session.reattachDeferral.active) {
      const ackCredit = takeCurrentTerminalDeliveryCredit()
      session.reattachDeferral.defer({
        data,
        ptyId,
        streamGeneration,
        imagesBefore: session.replayPayloadGeneration,
        ...(meta ? { meta } : {}),
        ...(ackCredit ? { ackCredit } : {})
      })
      return
    }
    const lastWaiting = session.hiddenRestoreQueue.chunks.at(-1)
    showLiveData(data, meta, ptyId, streamGeneration)
    if (session.hiddenRestoreQueue.chunks.at(-1) === lastWaiting && meta?.seq !== undefined) {
      const { seq, rawLength = data.length } = meta
      session.unwrittenOutput.finish(seq, rawLength, lastWaiting !== undefined)
    }
  }
  const showLiveData = (
    data: string,
    meta: PtyDataMeta | undefined,
    ptyId: string | null,
    streamGeneration: number
  ): void => {
    let arrivedData = data
    let arrivedMeta = meta
    const admitLiveStreamBytes = (
      bytes: string,
      carvedRemainder: string,
      streamChunk: Parameters<typeof session.admitStreamBytes>[1]
    ): string | null => {
      if (isDropSentinelMeta(arrivedMeta)) {
        return session.admitRecoveryBytes(bytes)
      }
      if (carvedRemainder !== streamChunk.data) {
        // The carved prefix completed a query held from an earlier chunk, so the remainder starts at
        // ground; but those bytes may have been answered directly instead of written, so xterm can
        // still hold the query's opening. Resume grounded rather than as a continuation.
        session.streamPosition.invalidate()
        if (bytes === carvedRemainder) {
          return session.admitStreamBytes(bytes, {
            ...streamChunk,
            data: bytes,
            midEscape: undefined
          })
        }
      }
      // A hidden ordering slice is a suffix of the chunk.
      return session.admitStreamBytes(bytes, { ...streamChunk, data: carvedRemainder })
    }
    // Only against the snapshot it was placed for: an exit clears that and restarts the numbering.
    if (
      ptyId &&
      session.earlyOutput?.streamGeneration === streamGeneration &&
      session.restoredSnapshot.belongsTo(ptyId)
    ) {
      meta = placeEarlyAttachOutput(session.earlyOutput, meta)
      arrivedMeta = meta
    }
    const sentText = meta?.coveredOutput ?? data
    // A cap sentinel carries no bytes but stands for output the PTY printed.
    if (sentText.length > 0 || meta?.droppedOutput === true) {
      session.hasReceivedPtyOutput = true
      session.restoreFlood.noteOutput()
      recordAgentHibernationPaneOutput(session.cacheKey)
      // Why: output is what arms a foreground read: an agent start always prints, and its exit redraws the prompt.
      session.agentCompletionCoordinator.observeOutputActivity()
    }
    session.observeStartupDraftPasteReadiness(sentText)
    session.resetHiddenOutputRestoreIfPtyChanged()
    session.observeLiveMode2031Chunk(data)
    // A gap before a chunk the newer image covers is healed by that image.
    if (meta?.droppedOutput === true && !newerImageShowsAll(meta)) {
      noteOutputLostAgain(session)
      // Why gated (rc.7.perf loop): a visible pane's cap-drop during its own restore is self-caused backpressure; defer to one post-flood repaint instead of re-arming per sentinel.
      if (meta?.background !== true && session.isForegroundRestoreBackpressureContext()) {
        session.noteHiddenOutputRestoreFloodBackpressure()
      } else {
        // Why: main dropped buffered output at the pending cap, so the stream has a gap; repaint from the main-owned snapshot instead of writing on.
        session.markHiddenOutputRestoreAfterGap(ptyId, streamGeneration)
        // Discarded sentinel bytes must not enter the PTY writer and consume pending restore; snapshot reset releases DEC 2026 when recovery arrives.
        if (data) {
          // The sentinel can carry query bytes carved from the bulk drop (extractCompleteRendererQueryData in main); replies must still flow.
          session.salvageRendererQueriesFromDiscardedRestoreData(data)
        }
        return
      }
    }
    observeTerminalBracketedPasteModeOutput(session.pane.terminal, data)
    // Why: under main side-effect authority these facts arrive via pty:sideEffect; byte-scanning here would double-fire. Remote PTYs / kill-switch-off keep this path.
    if (!session.mainSideEffectAuthority) {
      for (const link of session.observeTerminalGitHubPRLink(sentText)) {
        useAppStore.getState().observeTerminalGitHubPullRequestLink(session.deps.worktreeId, link, {
          tabId: session.deps.tabId,
          paneKey: makePaneKey(session.deps.tabId, session.pane.leafId),
          ptyId: session.transport.getPtyId(),
          executionHostId: session.transport.getExecutionHostId?.() ?? undefined
        })
      }
      session.commandLifecycle.handlePtyData(data)
    }
    session.commandCodeOutputStatusDetector?.observe(sentText)
    const codexBackfillNotice = session.codexBackfillErrorDetector?.observe(sentText)
    if (codexBackfillNotice) {
      session.reportError(codexBackfillNotice)
    }
    if (!data && isStandIn(meta)) {
      session.schedulePendingStartupCommandDelivery()
      return
    }
    // Why: split panes have visible-but-inactive panes the user watches; throttle only when the pane or whole document is hidden.
    const foreground =
      shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) && meta?.background !== true
    // Why: latch the hidden-delivery gate from the byte path too, covering a PTY id that arrives after the initial sync (no-op when current).
    if (!foreground) {
      session.syncHiddenRendererPtyDelivery()
    }
    const { seq: pushedImageEnd, isEscapeKnown = true } =
      session.restoredSnapshot.takePushedImageEndInside(ptyId, data, meta) ?? {}
    const uncovered = isEscapeKnown
      ? cutToOutputAfterNewerImage(session, data, meta, pushedImageEnd)
      : null
    if (uncovered) {
      if (!uncovered.data) {
        return
      }
      ;({ data, meta } = uncovered)
      arrivedData = data
      arrivedMeta = meta
    }
    // Post-restore reconciliation: drop chunks the snapshot covers, force a fresh restore for unmappable seq gaps; runs after byte observers, before any xterm write.
    const reconciliation: RestoredSnapshotReconciliation =
      pushedImageEnd !== undefined && !uncovered
        ? { action: 'force-fresh-restore' }
        : session.reconcileChunkAgainstRestoredSnapshot(data, meta)
    if (reconciliation.action === 'drop-duplicate') {
      return
    }
    if (reconciliation.action === 'force-fresh-restore') {
      noteOutputLostAgain(session)
      // Why gated (rc.7.perf loop): foreground-flood seq gaps are our own backpressure drops; snapshot-per-gap IS the loop, so retire the baseline and heal post-flood.
      if (foreground && session.isForegroundRestoreBackpressureContext()) {
        session.noteHiddenOutputRestoreFloodBackpressure()
        session.restoredSnapshot.clear()
        // fall through with the ORIGINAL data/meta — post-gap bytes are new
      } else {
        // Why: capture in-flight BEFORE the mark — on a visible pane the mark starts the restore synchronously and must not flag itself.
        const restoreWasInFlight = session.hiddenRestore.inFlight !== null
        session.markHiddenOutputRestoreAfterGap(ptyId, streamGeneration)
        const isKept = pushedImageEnd !== undefined || session.unwrittenOutput.isRemote
        let answeredQueries: PtyDataMeta['answeredQueries']
        if (!foreground && hasHiddenGraphicsOutputGap(session.transport, ptyId)) {
          answeredQueries = 'all'
        } else if (!isKept || !foreground) {
          answeredQueries = 'sizes-and-attributes'
        }
        answerQueriesOf(session, { data, ...meta }, answeredQueries, isKept)
        if (restoreWasInFlight) {
          session.hiddenRestore.requireFreshSnapshot()
        }
        if (isKept) {
          if (reconciliation.gapEndSeq !== undefined) {
            session.hiddenRestoreQueue.noteLostOutput(
              reconciliation.gapEndSeq,
              session.replayPayloadGeneration
            )
          }
          // A repaint shows its text but not its signals. Without one, doubled lines beat lost ones.
          const held = holdAnswered(data, meta, answeredQueries)
          session.queueLiveChunkDuringRestore(held.data, held.meta)
        }
        return
      }
    } else {
      data = reconciliation.data
      meta = reconciliation.meta
      if (reconciliation.isCut) {
        arrivedData = data
        arrivedMeta = meta
      }
    }
    // Where these bytes sit in the stream. Main's boundary flags describe the arrival's first byte,
    // so a chunk reconciliation cut down to a suffix starts at an unknown boundary unless the cut-off part proves it.
    const boundaryUnknown =
      data !== arrivedData &&
      !cutsAtGround(data, { data: arrivedData, midEscape: arrivedMeta?.midEscape })
    const streamChunk = {
      data,
      seq: meta?.seq,
      rawLength: meta?.rawLength,
      heldBefore: meta?.heldBefore,
      isCut: meta?.isCut,
      midEscape: boundaryUnknown ? ('unknown' as const) : arrivedMeta?.midEscape
    }
    if (session.rendererSequence.hasGapBefore(data, meta)) {
      // The rest of the query that began before the gap never comes.
      session.hiddenStartupRendererQueryPending = ''
    }
    // Why: a hidden Codex query can split just before visibility flips; hand xterm the completed query while other bytes still follow restore.
    const pendingForegroundQuery = foreground
      ? session.takeHiddenStartupRendererQueryPendingForForeground(data)
      : null
    if (pendingForegroundQuery?.consumedCurrentChars && meta?.seq !== undefined) {
      const startSeq = meta.seq - (meta.rawLength ?? data.length)
      const endSeq = startSeq + pendingForegroundQuery.consumedCurrentChars
      if (session.unwrittenOutput.takeQueries(endSeq, startSeq).length === 0) {
        // An image that shows it had it answered.
        pendingForegroundQuery.statelessQueryData = ''
      }
    }
    const rendererData = pendingForegroundQuery?.remainingData ?? data
    const rendererMeta = session.metaAfterConsumingCurrentChars(
      meta,
      pendingForegroundQuery?.consumedCurrentChars ?? 0
    )
    session.rendererSequence.observeRegression(meta)
    const orderedRendererData = foreground
      ? rendererData
      : session.rendererSequence.dataAfterOrdered(rendererData, rendererMeta)
    if (orderedRendererData === null) {
      // Why: renderer filtering can't map cleaned text back to raw seq offsets; rebuild from main instead of risking stale bytes.
      session.markHiddenOutputRestoreAfterGap(ptyId, streamGeneration)
      answerQueriesOf(
        session,
        { data: rendererData, ...rendererMeta },
        hasHiddenGraphicsOutputGap(session.transport, ptyId) ? 'all' : 'sizes-and-attributes'
      )
      session.schedulePendingStartupCommandDelivery()
      return
    }
    if (!foreground) {
      if (orderedRendererData.length < rendererData.length) {
        const orderedData = rendererData.slice(0, -orderedRendererData.length || undefined)
        const seq = rendererMeta?.seq && rendererMeta.seq - orderedRendererData.length
        const rawLength =
          (rendererMeta?.rawLength ?? rendererData.length) - orderedRendererData.length
        answerQueriesOf(session, { data: orderedData, seq, rawLength }, 'sizes-and-attributes')
      }
      if (orderedRendererData.length === 0) {
        session.rendererSequence.record(rendererMeta)
        session.schedulePendingStartupCommandDelivery()
        return
      }
    }
    // Keep source order aligned with sibling producers; xterm's async write buffer made the old inversion latent.
    if (pendingForegroundQuery?.oscColorQueryData && session.shouldAnswerPaneOscColorQueries()) {
      sendTerminalOscColorQueryReplies(
        pendingForegroundQuery.oscColorQueryData,
        session.pane.terminal,
        // Why: OSC color reply sent immediately so the remote debounce can't delay it past the program's read window (#7329).
        session.sendDesktopQueryReplyImmediate
      )
    }
    if (pendingForegroundQuery?.statelessQueryData) {
      writeQueriesToXterm(session, pendingForegroundQuery.statelessQueryData, true)
    }
    const restoreAppliesToCurrentPty =
      session.hiddenRestore.ptyId !== null &&
      session.transport.getPtyId() === session.hiddenRestore.ptyId
    if (!foreground && hasHiddenGraphicsOutputGap(session.transport, ptyId)) {
      // A delivered query still belongs to the renderer, even as the producer switches to dropping.
      answerQueriesOf(session, { data: orderedRendererData, ...rendererMeta }, 'all')
      if (session.hiddenRestore.inFlight && restoreAppliesToCurrentPty) {
        session.hiddenRestore.oweAgain()
        session.hiddenRestore.requireFreshSnapshot()
      } else if (!session.hiddenRestore.needed) {
        // The restore that this pane waited for has ended; the reveal must ask for another.
        session.markHiddenOutputRestoreAfterGap(ptyId, streamGeneration)
      }
    } else if (session.shouldSkipHiddenRendererOutput(foreground, orderedRendererData)) {
      session.skipHiddenRendererOutput(orderedRendererData)
    } else if (
      (session.hiddenRestore.needed || session.hiddenRestore.inFlight) &&
      restoreAppliesToCurrentPty
    ) {
      if (foreground) {
        if (pendingForegroundQuery?.statefulQueryData) {
          session.queueLiveChunkDuringRestore(pendingForegroundQuery.statefulQueryData)
        }
        session.queueLiveChunkDuringRestore(
          orderedRendererData,
          orderedRendererData === streamChunk.data
            ? {
                ...rendererMeta,
                midEscape: streamChunk.midEscape
              }
            : { ...rendererMeta, midEscape: 'unknown' }
        )
        session.requestHiddenOutputRestoreIfNeeded()
      } else {
        answerQueriesOf(
          session,
          { data: orderedRendererData, ...rendererMeta },
          'sizes-and-attributes'
        )
        if (session.hiddenRestore.inFlight) {
          session.hiddenRestore.oweAgain()
          session.hiddenRestore.requireFreshSnapshot()
        }
      }
      // Why: hidden chunks with a restore already latched are dropped; the reveal snapshot covers their bytes.
    } else {
      // Why: hidden panes normally get no bytes (main drops post-ingestion); stragglers ride the bounded background queue, overflow latches restore.
      if (pendingForegroundQuery?.statefulQueryData) {
        writeQueriesToXterm(session, pendingForegroundQuery.statefulQueryData, true)
      }
      session.writePtyOutputToXterm(
        admitLiveStreamBytes(orderedRendererData, rendererData, streamChunk) ?? '',
        foreground,
        { liveStartupBatch: true }
      )
      if (foreground) {
        session.rendererSequence.record(rendererMeta)
      }
    }

    session.schedulePendingStartupCommandDelivery()
  }
  session.unregisterE2ePtyDataInjection = registerE2eTerminalPtyDataInjection(
    session.cacheKey,
    (data, meta) => {
      if (!session.disposed) {
        session.dataCallback(data, meta)
      }
    }
  )
}
