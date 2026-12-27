import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'

export const MAX_BYTES = 64 * 1024 * 1024 // Bound image bytes before the renderer builds a Blob URL.
export const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_LABEL_CODE_UNITS = 40

/** Trimmed pet label capped without splitting an emoji, or `fallback` when blank. */
export function capPetLabel(raw: string, fallback: string): string {
  const label = raw.trim()
  return label.length > 0 ? sliceAtCodeUnitLimit(label, MAX_LABEL_CODE_UNITS) : fallback
}
