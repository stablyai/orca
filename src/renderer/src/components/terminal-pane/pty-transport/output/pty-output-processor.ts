import {
  extractAllOscTitles,
  extractAllOscTitleEntries
} from '../../../../../../shared/agent-status/title/osc-title-extraction'
import { extractOpenOscTitleTail } from '../../../../../../shared/agent-status/title/osc-title-scan-tail'
import {
  createAgentStatusOscProcessor,
  type ProgramActivityChange
} from '../../../../../../shared/agent-status/transport/agent-status-osc'
import { createProgramStatusSideEffectScanner } from '../../../../../../shared/program-status/terminal-agent-status-processor'

import { placeProgramActivityAmongTitles } from '../../../../../../shared/program-status/title-activity-order'
import {
  enqueueOrderedPtyEffects,
  removeSuppressedCursorNativeTitles
} from './pty-output-effect-ordering'
import { createBellDetector } from '../../../../../../shared/terminal/output/terminal-bell-detector'
import type { PtyDataMeta } from '../delivery/pty-dispatcher'
import {
  createPtyOutputSideEffectQueue,
  type PendingPtySideEffect
} from './pty-output-side-effect-queue'
import { createPtyOutputTitleObserver } from './pty-output-title-observer'
import { advancePartialEscapeTail } from '../../../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'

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
  const bellDetector = createBellDetector()
  let processAgentStatusChunk = createAgentStatusOscProcessor()
  let scanProgramStatus = createProgramStatusSideEffectScanner()
  let partialEscapeTail = ''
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
    programActivity: readonly ProgramActivityChange[]
  ): void {
    const carriedLength = titleScanTail.length
    const titleInput = carriedLength > 0 ? `${titleScanTail}${data}` : data
    const scannedForTitles = Boolean(onTitleChange && titleInput.includes('\x1b]'))
    // A bare trailing ESC is already held back by the agent status processor.
    titleScanTail = scannedForTitles ? extractOpenOscTitleTail(titleInput) : ''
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
      data.length > 0 &&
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

  function resetEscapeCarry(): void {
    processAgentStatusChunk = createAgentStatusOscProcessor()
    titleScanTail = ''
    partialEscapeTail = ''
  }

  function restoreSnapshotTail(tail: string): string | undefined {
    // Only the parser should hold a split status. Sending it to xterm too would leave an open OSC.
    processAgentStatusChunk = createAgentStatusOscProcessor()
    const { cleanData } = processAgentStatusChunk(tail)
    partialEscapeTail = tail
    return cleanData || undefined
  }

  function processData(
    data: string,
    callbacks: PtyOutputCallbacks,
    options: ProcessPtyOutputOptions = {},
    meta?: PtyDataMeta
  ): void {
    const rawLength = meta?.rawLength ?? data.length
    const suppressAttentionEvents = options.suppressAttentionEvents === true
    if (options.replayingBufferedData) {
      // A lost OSC 9999 terminator would let the old frame swallow the entire snapshot.
      resetEscapeCarry()
    }
    partialEscapeTail = advancePartialEscapeTail(partialEscapeTail, data)
    const processed = processAgentStatusChunk(data)
    data = processed.cleanData
    const pendingEscapeTailAnsi = options.pendingEscapeTailAnsi
      ? restoreSnapshotTail(options.pendingEscapeTailAnsi)
      : undefined
    const programStatus = scanProgramStatus(data)
    if (options.replayingBufferedData && callbacks.onReplayData) {
      const replayMeta = {
        ...(pendingEscapeTailAnsi ? { pendingEscapeTailAnsi } : {}),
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
      callbacks.onData?.(data, { ...meta, rawLength })
    } else {
      callbacks.onData?.(data)
    }
    // Why only activity: the execution host owns OSC 7501 rows, their lifetime and hook precedence.
    enqueueSideEffects(data, processed.payloads, suppressAttentionEvents, programStatus.activity)
    if (onTitleChange && pendingEscapeTailAnsi) {
      // The snapshot's pending escape is the stream state the next live chunk continues.
      titleScanTail = extractOpenOscTitleTail(pendingEscapeTailAnsi)
    }
  }

  return {
    processData,
    // Keeps the program status scanner, which must stay in step with the title observer's activity.
    resetEscapeCarry,
    clearAccumulatedState: () => {
      sideEffects.clear()
      titleObserver.reset()
      // Reset together: the scanner only reports changes against the activity the tracker held.
      scanProgramStatus = createProgramStatusSideEffectScanner()
      bellDetector.reset()
      partialEscapeTail = ''
      titleScanTail = ''
    },
    pausePendingSideEffects: () => {
      sideEffects.pause()
      titleObserver.clearStaleTitleTimer()
    },
    flushPendingSideEffects: sideEffects.flush,
    resetAgentStatusCarry: () => {
      processAgentStatusChunk = createAgentStatusOscProcessor()
      scanProgramStatus = createProgramStatusSideEffectScanner()
      titleScanTail = ''
    },
    getPendingEscapeTailAnsi: () => partialEscapeTail,
    disposePendingSideEffectGauge: sideEffects.disposeGauge
  }
}
