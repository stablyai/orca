import {
  activeBuffer,
  bufferSnapshot,
  measureDivergence,
  reachRenderInternals,
  releaseRenderDesyncReadback,
  type SentinelRenderInternals
} from './terminal-render-desync-frame'
import { readSentinelWeightProbe } from './terminal-render-desync-weight-probe'
import type { SentinelEvidence } from './terminal-render-desync-sentinel'

export type SentinelSnapshot = Omit<SentinelEvidence, 'captureId'>
export const MAX_EVIDENCE_ENTRIES = 4

/** Capture one pane unconditionally and leave its broken state intact for further inspection. */
export function snapshotManualRenderDesync(
  paneKey: string,
  terminal: unknown
): SentinelSnapshot | undefined {
  const internals = reachRenderInternals(terminal)
  if (!internals) {
    console.warn(`[terminal] manual desync capture failed for ${paneKey}: no renderer internals`)
    return undefined
  }
  // Manual capture must survive failed readback; PNG/probe data still provide evidence.
  let measured: ReturnType<typeof measureDivergence> = null
  try {
    const buffer = activeBuffer(terminal)
    measured = buffer && measureDivergence(internals, buffer)
  } catch {
    measured = null
  } finally {
    releaseRenderDesyncReadback()
  }
  return snapshotRenderDesync(
    paneKey,
    terminal,
    internals,
    measured ?? { textCells: 0, missing: 0, missPct: 0 },
    'manual'
  )
}

export function snapshotRenderDesync(
  paneKey: string,
  terminal: unknown,
  internals: SentinelRenderInternals,
  divergence: { textCells: number; missing: number; missPct: number },
  trigger: SentinelEvidence['trigger']
): SentinelSnapshot {
  const buffer = activeBuffer(terminal)
  return {
    paneKey,
    when: Date.now(),
    trigger,
    divergence: {
      textCells: divergence.textCells,
      missing: divergence.missing,
      missPct: divergence.missPct
    },
    paused: internals.isPaused,
    rendererState: internals.rendererState,
    weightProbe: readSentinelWeightProbe(terminal, buffer, internals.rows, internals.cols),
    livePngDataUrl: internals.canvas.toDataURL(),
    bufferText: buffer ? bufferSnapshot(buffer, internals.rows) : ''
  }
}
