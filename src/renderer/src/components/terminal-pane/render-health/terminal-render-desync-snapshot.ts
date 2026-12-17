import { holdAutomaticChunkRecovery } from '@/app-shell/startup/lazy-chunk-recovery-guards'
import {
  activeBuffer,
  bufferSnapshot,
  measureDivergence,
  reachRenderInternals,
  releaseRenderDesyncReadback,
  type SentinelRendererState,
  type SentinelRenderInternals
} from './terminal-render-desync-frame'
import {
  readSentinelWeightProbe,
  type SentinelWeightProbe
} from './terminal-render-desync-weight-probe'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export const MAX_EVIDENCE_ENTRIES = 4

export type SentinelEvidence = {
  captureId: string
  paneKey: string
  when: number
  trigger: 'divergence' | 'manual'
  divergence: { textCells: number; missing: number; missPct: number }
  paused: boolean
  rendererState: SentinelRendererState
  weightProbe: SentinelWeightProbe
  livePngDataUrl?: string
  bufferText?: string
  persistedDirectory?: string
}

export type ManualSnapshot = { entry: SentinelEvidence; discard: () => void }

const pendingCaptures = new Map<string, () => void>()
export const evidence: SentinelEvidence[] = []

export function isCapturePending(paneKey: string): boolean {
  return pendingCaptures.has(paneKey)
}

export function finishEvidenceCapture(paneKey: string): void {
  pendingCaptures.get(paneKey)?.()
  pendingCaptures.delete(paneKey)
}

/** Capture one pane unconditionally and leave its broken state intact for further inspection. */
export function snapshotManualRenderDesync(
  paneKey: string,
  terminal: unknown
): ManualSnapshot | undefined {
  if (isCapturePending(paneKey) || evidence.length >= MAX_EVIDENCE_ENTRIES) {
    console.warn(`[terminal] manual desync capture skipped for ${paneKey}: budget or in flight`)
    return undefined
  }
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
  const entry = buildEvidenceEntry(
    paneKey,
    terminal,
    internals,
    measured ?? { textCells: 0, missing: 0, missPct: 0 },
    'manual'
  )
  return { entry, discard: () => discardEvidence(entry) }
}

export function buildEvidenceEntry(
  paneKey: string,
  terminal: unknown,
  internals: SentinelRenderInternals,
  divergence: { textCells: number; missing: number; missPct: number },
  trigger: SentinelEvidence['trigger']
): SentinelEvidence {
  const buffer = activeBuffer(terminal)
  const entry: SentinelEvidence = {
    captureId: createCaptureId(paneKey),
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
  // Another chunk can fail during the sentinel import or the evidence write.
  pendingCaptures.set(paneKey, holdAutomaticChunkRecovery())
  evidence.push(entry)
  return entry
}

export function discardEvidence(entry: SentinelEvidence): void {
  const index = evidence.indexOf(entry)
  if (index !== -1) {
    evidence.splice(index, 1)
    finishEvidenceCapture(entry.paneKey)
    entry.livePngDataUrl = undefined
    entry.bufferText = undefined
  }
}

/** Use only leaf identity plus UUID nonce to fit main’s 120-character capture-ID cap; full tab:leaf keys overflow it. */
const MAX_CAPTURE_ID_PANE_PART_LENGTH = 40

function createCaptureId(paneKey: string): string {
  const panePart = paneKey.replace(/[^a-zA-Z0-9_-]/g, '-').slice(-MAX_CAPTURE_ID_PANE_PART_LENGTH)
  const nonce = createBrowserUuid()
  return `${Date.now()}-${panePart}-${nonce}`
}
