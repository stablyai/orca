/** The effort track's proportions, as fractions of its height. */
export const THUMB_INSET = 0.075
/** How much wider the thumb grows while held. */
export const THUMB_GROW = 1.24
/** The height of the bump the label rides in, above the track. */
export const BUMP = 0.64
const SHOULDER = 0.72
const MIN_SHOULDER = 0.35
const LABEL_PAD = 0.32

type Track = { width: number; height: number }

export type EffortBumpFit = {
  showModel: boolean
  plateau: number
  shoulder: number
  labelMax: number
}

/**
 * What the bump can carry on the track's straight top edge: the model and level when both fit, else
 * the level alone, with the shoulders narrowing and finally the label truncating on a narrow track.
 */
export function effortBumpFit(track: Track, label: { full: number; level: number }): EffortBumpFit {
  const h = track.height
  const straight = Math.max(0, track.width - h)
  const pad = h * LABEL_PAD
  const room = (width: number): number => straight - width - 2 * pad
  const showModel = label.full > label.level && room(label.full) >= 2 * h * SHOULDER
  const width = showModel ? label.full : label.level
  const shoulder = Math.max(h * MIN_SHOULDER, Math.min(h * SHOULDER, room(width) / 2))
  const plateau = Math.max(2 * pad, Math.min(width + 2 * pad, straight - 2 * shoulder))
  return { showModel, plateau, shoulder, labelMax: plateau - 2 * pad }
}

/**
 * The track's outline, with a bump grown out of its top edge over `cx` while `open`. Closed, the
 * bump is flat, so the path keeps one command list and the browser can morph `d` between the two.
 */
export function effortShellPath(
  track: Track,
  cx: number,
  fit: Pick<EffortBumpFit, 'plateau' | 'shoulder'>,
  open: boolean
): { d: string; labelX: number } {
  const { width: w, height: h } = track
  const r = h / 2
  const bump = h * BUMP
  const { plateau, shoulder } = fit
  // The bump stays on the straight top edge; near either end the label stops short of the thumb.
  const half = plateau / 2 + shoulder
  const x = w - 2 * (r + half) < 0 ? w / 2 : Math.min(w - r - half, Math.max(r + half, cx))
  const footL = x - half
  const platL = x - plateau / 2
  const platR = x + plateau / 2
  const footR = x + half
  const top = open ? 0 : bump
  const base = bump
  const bottom = bump + h
  const n = (value: number): string => value.toFixed(2)
  const d = [
    `M${n(r)} ${n(bottom)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(r)} ${n(base)}`,
    `H${n(footL)}`,
    // Each shoulder leaves the track and meets the label flat, so the bump reads as one outline.
    `C${n(footL + shoulder * 0.55)} ${n(base)} ${n(platL - shoulder * 0.45)} ${n(top)} ${n(platL)} ${n(top)}`,
    `H${n(platR)}`,
    `C${n(platR + shoulder * 0.45)} ${n(top)} ${n(footR - shoulder * 0.55)} ${n(base)} ${n(footR)} ${n(base)}`,
    `H${n(w - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(w - r)} ${n(bottom)}`,
    'Z'
  ].join('')
  return { d, labelX: x }
}
