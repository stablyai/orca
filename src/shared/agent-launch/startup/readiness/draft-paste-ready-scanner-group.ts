import type { DraftPasteMarkerSignal } from '../../catalog/tui-agent-config-types'
import {
  advanceAnchorStreamTail,
  DEC_PRIVATE_CSI_PREFIX,
  hasPrivateCsiInChunkOrSeam,
  scanAnchorVariant,
  trailingPrivateCsiPrefix,
  type AnchorScanState
} from './draft-paste-anchor-prefilter'
import {
  createDraftPasteReadyScanner,
  createSingleSignalMarkerAnchors,
  type DraftPasteReadyScanner
} from './draft-paste-ready-scanner'

export type DraftPasteReadyScannerGroup = {
  observe: (data: string) => void
  hasSeen: (signal: DraftPasteMarkerSignal) => boolean
}

/** Share one `ESC[?` prefilter and split-anchor tail across all single-signal composer scanners. */
export function createDraftPasteReadyScannerGroup(
  signals: readonly DraftPasteMarkerSignal[]
): DraftPasteReadyScannerGroup {
  type PrefilteredEntry = {
    signal: DraftPasteMarkerSignal
    anchorStates: AnchorScanState[]
    seen: boolean
  }
  type AlwaysScanEntry = {
    signal: DraftPasteMarkerSignal
    scanner: DraftPasteReadyScanner
    seen: boolean
  }

  const seenBySignal = new Map<DraftPasteMarkerSignal, boolean>()
  const prefilteredEntries: PrefilteredEntry[] = []
  const alwaysScanEntries: AlwaysScanEntry[] = []
  let maxCarryChars = 0

  for (const signal of signals) {
    if (seenBySignal.has(signal)) {
      continue
    }
    seenBySignal.set(signal, false)
    const anchorStates = createSingleSignalMarkerAnchors(signal)
    if (
      anchorStates !== null &&
      anchorStates.every((state) => state.enter.startsWith(DEC_PRIVATE_CSI_PREFIX))
    ) {
      for (const state of anchorStates) {
        if (state.carryChars > maxCarryChars) {
          maxCarryChars = state.carryChars
        }
      }
      prefilteredEntries.push({ signal, anchorStates, seen: false })
      continue
    }
    alwaysScanEntries.push({ signal, scanner: createDraftPasteReadyScanner(signal), seen: false })
  }

  let streamTail = ''
  let tailHasPrivateCsi = false
  let armedAnchorCount = 0
  let unseenPrefiltered = prefilteredEntries.length
  let unseenAlwaysScan = alwaysScanEntries.length

  return {
    observe(data: string): void {
      if (data.length === 0 || (unseenPrefiltered === 0 && unseenAlwaysScan === 0)) {
        return
      }
      if (unseenAlwaysScan > 0) {
        for (const entry of alwaysScanEntries) {
          if (!entry.seen && entry.scanner.observe(data).ready) {
            entry.seen = true
            seenBySignal.set(entry.signal, true)
            unseenAlwaysScan -= 1
          }
        }
      }
      if (unseenPrefiltered === 0) {
        return
      }
      if (
        armedAnchorCount === 0 &&
        !hasPrivateCsiInChunkOrSeam(streamTail, tailHasPrivateCsi, data)
      ) {
        streamTail = trailingPrivateCsiPrefix(streamTail, data)
        tailHasPrivateCsi = false
        return
      }
      for (const entry of prefilteredEntries) {
        if (entry.seen) {
          continue
        }
        let ready = false
        for (const state of entry.anchorStates) {
          const wasArmed = state.sawMarkerAnchor
          if (scanAnchorVariant(state, streamTail, data)) {
            ready = true
          }
          if (state.sawMarkerAnchor !== wasArmed) {
            armedAnchorCount += state.sawMarkerAnchor ? 1 : -1
          }
        }
        if (ready) {
          entry.seen = true
          seenBySignal.set(entry.signal, true)
          unseenPrefiltered -= 1
          for (const state of entry.anchorStates) {
            if (state.sawMarkerAnchor) {
              state.sawMarkerAnchor = false
              armedAnchorCount -= 1
            }
          }
        }
      }
      streamTail = advanceAnchorStreamTail(streamTail, data, maxCarryChars)
      tailHasPrivateCsi = streamTail.includes(DEC_PRIVATE_CSI_PREFIX)
    },
    hasSeen(signal: DraftPasteMarkerSignal): boolean {
      return seenBySignal.get(signal) ?? false
    }
  }
}
