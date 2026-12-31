import {
  extractAllOscTitles,
  extractAllOscTitleEntries
} from '#shared/agent-status/title/osc-title-extraction'
import { extractOpenOscTitleTail } from '#shared/agent-status/title/osc-title-scan-tail'
import {
  createAgentStatusOscProcessor,
  type ProgramActivityChange
} from '#shared/agent-status/transport/agent-status-osc'
import { createProgramStatusSideEffectScanner } from '#shared/program-status/terminal-agent-status-processor'

import { placeProgramActivityAmongTitles } from '#shared/program-status/title-activity-order'
import {
  enqueueOrderedPtyEffects,
  removeSuppressedCursorNativeTitles
} from './pty-output-effect-ordering'
import { createBellDetector } from '#shared/terminal/output/terminal-bell-detector'
import type { PtyDataMeta } from '../delivery/pty-dispatcher'
import {
  createPtyOutputSideEffectQueue,
  type PendingPtySideEffect
} from './pty-output-side-effect-queue'
import { ImageStatusRecord, mayStartStatusRecord, STATUS_RECORD_START } from './image-status-record'
import { createPtyOutputTitleObserver } from './pty-output-title-observer'
import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'

// A record holds no other control characters.
// eslint-disable-next-line no-control-regex -- terminal control sequences
const REST_OF_STATUS_RECORD = /^[^\x00-\x1f]*(\x07|\x1b\\|$)/

type PtyOutputCallbacks = Parameters<PtyTransport['connect']>[0]['callbacks']

export type PtyOutputProcessorOptions = Pick<
  IpcPtyTransportOptions,
  | 'onTitleChange'
  | 'onBell'
  | 'onAgentBecameIdle'
  | 'onAgentBecameWorking'
  | 'onAgentExited'
  | 'onAgentStatus'
> & {
  initialAgentTitle?: string
}

export type ProcessPtyOutputOptions = {
  replayingBufferedData?: boolean
  suppressAttentionEvents?: boolean
  pendingEscapeTailAnsi?: string
  kittyKeyboardFlags?: number
  snapshotSeq?: number
  alternateScreen?: boolean
  terminalOwner?: 'shell'
  lastTitle?: string
  snapshotCols?: number
  snapshotRows?: number
  carriesNormalBuffer?: boolean
  carriesHistory?: boolean
}

export function createPtyOutputProcessor({
  onTitleChange,
  onBell,
  onAgentBecameIdle,
  onAgentBecameWorking,
  onAgentExited,
  onAgentStatus,
  initialAgentTitle
}: PtyOutputProcessorOptions) {
  let bellDetector = createBellDetector()
  let processAgentStatusChunk = createAgentStatusOscProcessor()
  /** Reads what the program really sent, while that differs from what this gets; null otherwise. */
  let processObservedChunk: typeof processAgentStatusChunk | null = null
  let scanProgramStatus = createProgramStatusSideEffectScanner()
  let partialEscapeTail = ''
  /** Set by an image, or by text in place of output that one shows, until output with a position comes. */
  let shownBefore: {
    /** Where the image ends; undefined behind text in place of output. */
    imageSeq?: number
    /** Where an older host's image ends that does not tell its escape. */
    hiddenEscapeAt?: number
  } | null = null
  /** Set by the first image or output: every host tells what an image before that ends in. */
  let hasStarted = false
  const imageStatusRecord = new ImageStatusRecord()
  let outputSeq: number | undefined
  let ignoresOpenStatusRecord = false
  /** Where the output before the last images ended, and in what: an older host goes on there behind its image. */
  let outputBeforeImage: {
    seq: number
    bellDetector: typeof bellDetector
    processAgentStatusChunk: typeof processAgentStatusChunk
    partialEscapeTail: string
    titleScanTail: string
  } | null = null
  // Unterminated OSC title prefix from earlier chunks, so titles split across chunks are still read.
  let titleScanTail = ''
  const titleObserver = createPtyOutputTitleObserver({
    onTitleChange,
    onAgentBecameIdle,
    onAgentBecameWorking,
    onAgentExited,
    initialAgentTitle
  })
  const sideEffects = createPtyOutputSideEffectQueue({
    countWorkingTitles: titleObserver.countWorkingTitles,
    apply: (effect) => {
      // Replay seeds agreement with the change-only scanner without publishing restored bytes as live status.
      for (const activity of effect.programActivity ?? []) {
        if (effect.suppressAttentionEvents) {
          titleObserver.seedProgramActivity(activity)
        } else {
          titleObserver.applyProgramActivity(activity)
        }
      }
      if (onAgentStatus) {
        for (const payload of effect.payloads) {
          onAgentStatus(payload)
        }
      }
      titleObserver.processObservedTitles(
        effect.titles,
        effect.titleScanEffect,
        effect.suppressAttentionEvents
      )
      if (onBell && effect.containsBell) {
        onBell()
      }
    }
  })

  function enqueueSideEffects(
    data: string,
    payloads: ReturnType<typeof processAgentStatusChunk>['payloads'],
    suppressAttentionEvents: boolean,
    programActivity: readonly ProgramActivityChange[],
    hasOutput: boolean
  ): void {
    const carriedLength = titleScanTail.length
    const titleInput = carriedLength > 0 ? `${titleScanTail}${data}` : data
    const scannedForTitles = Boolean(onTitleChange && titleInput.includes('\x1b]'))
    // A bare trailing ESC is already held back by the agent status processor.
    if (data) {
      titleScanTail = scannedForTitles ? extractOpenOscTitleTail(titleInput) : ''
    }
    // Why offsets only with activity: ordinary chunks keep the cheaper title-only scan.
    const titleEntries =
      scannedForTitles && programActivity.length > 0 ? extractAllOscTitleEntries(titleInput) : null
    const titles = titleEntries
      ? titleEntries.map((entry) => entry.title)
      : scannedForTitles
        ? extractAllOscTitles(titleInput)
        : []
    // Activity offsets index `data`, so shift title ends past the carried prefix.
    const titleEnds = titleEntries?.map((entry) => entry.end - carriedLength)
    const ignoredCursorNativeTitle = removeSuppressedCursorNativeTitles(
      titles,
      sideEffects.isDrained() ? titleObserver.getLastEmittedTitle() : null,
      titleEnds
    )
    const placedActivity =
      programActivity.length > 0
        ? placeProgramActivityAmongTitles(titleEnds ?? [], programActivity)
        : []
    const deliveredPayloads =
      onAgentStatus && !suppressAttentionEvents && payloads.length > 0 ? payloads : []
    const containsBell = Boolean(
      onBell && !suppressAttentionEvents && bellDetector.chunkContainsBell(data)
    )
    const needsStaleTitleProbe = Boolean(
      onTitleChange &&
      hasOutput &&
      titles.length === 0 &&
      !suppressAttentionEvents &&
      (titleObserver.countWorkingTitles([titleObserver.getLastEmittedTitle() ?? '']) > 0 ||
        sideEffects.pendingWorkingTitleCount() > 0)
    )
    const shouldEmitEmptyTitleScan = scannedForTitles || needsStaleTitleProbe
    const titleScanEffect: PendingPtySideEffect['titleScanEffect'] = ignoredCursorNativeTitle
      ? 'ignored-cursor-native'
      : shouldEmitEmptyTitleScan
        ? 'stale-probe'
        : 'none'
    if (
      !shouldEmitEmptyTitleScan &&
      deliveredPayloads.length === 0 &&
      !containsBell &&
      placedActivity.length === 0
    ) {
      return
    }

    if (deliveredPayloads.length === 0 && titles.length === 0) {
      sideEffects.enqueue({
        ...(placedActivity.length > 0
          ? { programActivity: placedActivity.map(({ activity }) => activity) }
          : {}),
        payloads: [],
        titles: [],
        titleScanEffect,
        containsBell,
        suppressAttentionEvents
      })
    } else {
      enqueueOrderedPtyEffects(sideEffects.enqueue, {
        payloads: deliveredPayloads,
        titles,
        placedActivity,
        emptyTitleScanEffect: shouldEmitEmptyTitleScan ? titleScanEffect : 'none',
        containsBell,
        suppressAttentionEvents
      })
    }
    sideEffects.scheduleDrain()
  }

  /** Output that starts at `startSeq` continues either the image or the output before it. */
  function continueBehindImage(data: string, startSeq: number, imageSeq?: number): void {
    const before = outputBeforeImage
    outputBeforeImage = null
    const continuesImage = imageSeq === undefined || startSeq === imageSeq
    if (continuesImage && (partialEscapeTail || before?.seq !== startSeq)) {
      return
    }
    const continuesOutput = before?.seq === startSeq
    partialEscapeTail = continuesOutput ? before.partialEscapeTail : ''
    titleScanTail = continuesOutput ? before.titleScanTail : ''
    bellDetector = before?.bellDetector ?? createBellDetector()
    if (continuesOutput) {
      processAgentStatusChunk = before.processAgentStatusChunk
    } else if (startSeq > (before?.seq ?? Infinity)) {
      leaveStatusRecord(before?.partialEscapeTail ?? '', data)
    }
  }

  /** Output is missing between `heldBack` and `data`. */
  function leaveStatusRecord(heldBack: string, data: string): void {
    processAgentStatusChunk = createAgentStatusOscProcessor()
    if (heldBack.startsWith(STATUS_RECORD_START) && REST_OF_STATUS_RECORD.test(data)) {
      // The end of a status record must not show, but what is left of it is no report.
      processAgentStatusChunk(`${STATUS_RECORD_START}!`)
      ignoresOpenStatusRecord = true
    }
  }

  function processData(
    data: string,
    callbacks: PtyOutputCallbacks,
    options: ProcessPtyOutputOptions = {},
    meta?: PtyDataMeta
  ): void {
    const rawLength = meta?.rawLength ?? data.length
    const suppressAttentionEvents = options.suppressAttentionEvents === true
    const { snapshotSeq } = options
    const shown = shownBefore
    const startSeq = meta?.seq === undefined ? undefined : meta.seq - rawLength
    if (shown && startSeq !== undefined) {
      continueBehindImage(data, startSeq, shown.imageSeq)
    }
    const escapeUnknown =
      shown?.hiddenEscapeAt !== undefined &&
      startSeq !== undefined &&
      startSeq >= shown.hiddenEscapeAt
    const followsLostOutput = escapeUnknown && startSeq !== shown.hiddenEscapeAt
    const escapeBefore = partialEscapeTail
    const lastSeq = outputSeq
    const followsOutput = startSeq !== undefined && startSeq === lastSeq
    if (options.snapshotSeq !== undefined && outputSeq !== undefined) {
      outputBeforeImage ??= {
        seq: outputSeq,
        bellDetector,
        processAgentStatusChunk,
        partialEscapeTail,
        titleScanTail
      }
    }
    if (snapshotSeq !== undefined) {
      const isEscapeTold =
        !hasStarted ||
        options.pendingEscapeTailAnsi !== undefined ||
        outputBeforeImage?.seq === snapshotSeq
      shownBefore = {
        imageSeq: snapshotSeq,
        hiddenEscapeAt: isEscapeTold ? undefined : snapshotSeq
      }
    } else {
      const isStandIn = meta !== undefined && meta.seq === undefined && !meta.droppedOutput
      shownBefore = isStandIn ? { hiddenEscapeAt: shown?.hiddenEscapeAt } : null
    }
    hasStarted ||= snapshotSeq !== undefined || meta?.seq !== undefined
    if (outputBeforeImage && outputBeforeImage.seq === options.snapshotSeq && data) {
      // An older host leaves out the escape that its image ends in, but the output has just shown it.
      const escape = outputBeforeImage.partialEscapeTail
      if (escape && !mayStartStatusRecord(escape)) {
        options = { ...options, pendingEscapeTailAnsi: options.pendingEscapeTailAnsi ?? escape }
      }
    }
    outputSeq = meta?.seq ?? (shownBefore ? outputSeq : undefined)
    const isBehindGap =
      meta?.droppedOutput === true || (startSeq !== undefined && startSeq > (lastSeq ?? Infinity))
    if (!shown && isBehindGap) {
      partialEscapeTail = ''
    }
    partialEscapeTail = advanceWholeEscapeTail(partialEscapeTail, data)
    if (options.pendingEscapeTailAnsi) {
      partialEscapeTail = options.pendingEscapeTailAnsi
    }
    if (options.snapshotSeq !== undefined && (data || options.pendingEscapeTailAnsi)) {
      // An unfinished status record from before the image would swallow its start, which clears the screen.
      processAgentStatusChunk = createAgentStatusOscProcessor()
      processObservedChunk = null
      const openEscape = options.pendingEscapeTailAnsi ?? escapeBefore
      if (openEscape) {
        // The end of a record that the reader held back until now must not ring.
        bellDetector = createBellDetector()
        bellDetector.chunkContainsBell(openEscape)
      }
    }
    if (options.snapshotSeq !== undefined) {
      imageStatusRecord.noteImage(options.pendingEscapeTailAnsi, options.snapshotSeq)
    }
    if (!shown && isBehindGap) {
      leaveStatusRecord(processAgentStatusChunk.heldBack(), data)
    }
    if (ignoresOpenStatusRecord) {
      const rest = REST_OF_STATUS_RECORD.exec(data)
      if (!rest) {
        // It was no status record after all.
        processAgentStatusChunk = createAgentStatusOscProcessor()
      }
      ignoresOpenStatusRecord = rest !== null && rest[1] === ''
    }
    const heldBefore = processAgentStatusChunk.heldBack()
    const processed = processAgentStatusChunk(data)
    if (meta?.seq !== undefined) {
      processed.payloads.unshift(...imageStatusRecord.readRest(data, meta.seq - rawLength))
    } else if (meta) {
      imageStatusRecord.noteStandIn(data)
    }
    const arrived = data
    if (meta?.coveredOutput !== undefined) {
      processObservedChunk ??= createAgentStatusOscProcessor()
    }
    if (meta && processObservedChunk) {
      const coveredOutput = processObservedChunk(meta.coveredOutput ?? data).cleanData
      if (meta.coveredOutput === undefined && data && coveredOutput === processed.cleanData) {
        processObservedChunk = null
      } else {
        meta = { ...meta, coveredOutput }
      }
    }
    data = processed.cleanData
    const programStatus = scanProgramStatus(data)
    if (options.replayingBufferedData && callbacks.onReplayData) {
      const replayMeta = {
        ...(options.pendingEscapeTailAnsi !== undefined
          ? { pendingEscapeTailAnsi: options.pendingEscapeTailAnsi }
          : {}),
        ...(options.kittyKeyboardFlags !== undefined
          ? { kittyKeyboardFlags: options.kittyKeyboardFlags }
          : {}),
        ...(options.snapshotSeq !== undefined ? { snapshotSeq: options.snapshotSeq } : {}),
        ...(options.alternateScreen !== undefined
          ? { alternateScreen: options.alternateScreen }
          : {}),
        ...(options.terminalOwner ? { terminalOwner: options.terminalOwner } : {}),
        ...(options.lastTitle !== undefined ? { lastTitle: options.lastTitle } : {}),
        ...(options.snapshotCols !== undefined && options.snapshotRows !== undefined
          ? { snapshotCols: options.snapshotCols, snapshotRows: options.snapshotRows }
          : {}),
        ...(options.carriesNormalBuffer ? { carriesNormalBuffer: true } : {}),
        ...(options.carriesHistory ? { carriesHistory: true } : {})
      }
      if (Object.keys(replayMeta).length > 0) {
        callbacks.onReplayData(data, replayMeta)
      } else {
        callbacks.onReplayData(data)
      }
    } else if (meta) {
      callbacks.onData?.(data, {
        ...meta,
        rawLength,
        ...(data !== arrived && rawLength === arrived.length ? { unstrippedData: arrived } : {}),
        ...((followsOutput || (shown && !followsLostOutput)) && escapeBefore
          ? { escapeBefore }
          : {}),
        ...(heldBefore ? { heldBefore } : {}),
        ...(escapeUnknown ? { escapeUnknown } : {})
      })
    } else {
      callbacks.onData?.(data)
    }
    if (options.replayingBufferedData) {
      titleScanTail = ''
    }
    // Why only activity: the execution host owns OSC 7501 rows, their lifetime and hook precedence.
    enqueueSideEffects(
      data,
      processed.payloads,
      suppressAttentionEvents,
      programStatus.activity,
      data.length > 0 || Boolean(meta?.coveredOutput)
    )
    if (onTitleChange && options.pendingEscapeTailAnsi) {
      // The snapshot's pending escape is the stream state the next live chunk continues.
      titleScanTail = extractOpenOscTitleTail(options.pendingEscapeTailAnsi)
    }
  }

  return {
    processData,
    clearAccumulatedState: () => {
      sideEffects.clear()
      titleObserver.reset()
      // Reset together: the scanner only reports changes against the activity the tracker held.
      scanProgramStatus = createProgramStatusSideEffectScanner()
      bellDetector.reset()
      partialEscapeTail = ''
      titleScanTail = ''
      outputSeq = undefined
      outputBeforeImage = null
      shownBefore = null
      hasStarted = false
    },
    /** The next output does not go on where the last image or stand-in ended. */
    noteSkippedOutput: () => {
      shownBefore = null
      outputSeq = undefined
      partialEscapeTail = ''
    },
    /** The host dropped output, so nothing tells whether the next one goes on where a stand-in ended. */
    noteDroppedOutput: () => {
      if (shownBefore?.imageSeq === undefined) {
        shownBefore = null
      }
    },
    pausePendingSideEffects: () => {
      sideEffects.pause()
      titleObserver.clearStaleTitleTimer()
    },
    flushPendingSideEffects: sideEffects.flush,
    resetAgentStatusCarry: () => {
      processAgentStatusChunk = createAgentStatusOscProcessor()
      processObservedChunk = null
      scanProgramStatus = createProgramStatusSideEffectScanner()
      titleScanTail = ''
    },
    getPendingEscapeTailAnsi: () => partialEscapeTail,
    disposePendingSideEffectGauge: sideEffects.disposeGauge
  }
}
