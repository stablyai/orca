// The phone's two terminal key rows: which keys fit at full touch size, and which go under ⋯.

export type PhoneTerminalKeyId =
  | 'escape'
  | 'tab'
  | 'ctrl'
  | 'alt'
  | 'backspace'
  | 'more'
  | 'arrowLeft'
  | 'arrowUp'
  | 'arrowDown'
  | 'arrowRight'
  | 'paste'
  | 'enter'

/** Each key's touch box is its visible box: at least this tall and wide, with no hit slop. */
export const PHONE_KEY_SIZE = 48
export const PHONE_ROW_GAP = 8
const ENTER_WIDE = 60
const GAPS = [8, 4] as const
// Below this the row keeps only a 4 pt margin on each side.
const WIDE_INSET_MIN_WIDTH = 340
// Labels stop growing past this text scale, so the largest sizes still leave every kept key reachable.
export const PHONE_KEY_MAX_FONT_SCALE = 2
const LABEL_FONT_SIZE = 13
// A monospace glyph is about 0.6 em wide; round up so the estimate never clips a label.
const MONO_GLYPH_EM = 0.62
export const PHONE_KEY_LABEL_PADDING = 4

const UPPER: readonly PhoneTerminalKeyId[] = ['escape', 'tab', 'ctrl', 'alt', 'backspace', 'more']
const LOWER: readonly PhoneTerminalKeyId[] = [
  'arrowLeft',
  'arrowUp',
  'arrowDown',
  'arrowRight',
  'paste',
  'enter'
]
// Least-used first. Esc, Ctrl, Alt, More, ↑, ↓, Paste and Enter always stay on the row.
const UPPER_OVERFLOW: readonly PhoneTerminalKeyId[] = ['tab', 'backspace']
const LOWER_OVERFLOW: readonly PhoneTerminalKeyId[] = ['arrowLeft', 'arrowRight']

// Text the key shows; null for icon keys, whose size does not follow the text scale.
const LABELS: Record<PhoneTerminalKeyId, string | null> = {
  escape: 'Esc',
  tab: 'Tab',
  ctrl: 'Ctrl',
  alt: 'Alt',
  backspace: '⌫',
  more: null,
  arrowLeft: '←',
  arrowUp: '↑',
  arrowDown: '↓',
  arrowRight: '→',
  paste: null,
  enter: 'Enter'
}

export type PhoneTerminalKeyRow = {
  readonly ids: readonly PhoneTerminalKeyId[]
  readonly gap: number
}

export type PhoneTerminalKeyRowsPlan = {
  /** One row when every key fits on a line (a phone on its side), otherwise two. */
  readonly rows: readonly PhoneTerminalKeyRow[]
  /** Side margin of the rows. */
  readonly inset: number
  /** The narrowest each key may get; keys then share the row's spare width. */
  readonly minWidths: Readonly<Record<PhoneTerminalKeyId, number>>
  /** Built-in keys that did not fit, which the ⋯ sheet lists instead. */
  readonly overflow: readonly PhoneTerminalKeyId[]
}

function minWidthsFor(fontScale: number): Record<PhoneTerminalKeyId, number> {
  const scale = Math.min(Math.max(fontScale, 1), PHONE_KEY_MAX_FONT_SCALE)
  const out = {} as Record<PhoneTerminalKeyId, number>
  for (const id of [...UPPER, ...LOWER]) {
    const label = LABELS[id]
    const text = label
      ? Math.ceil([...label].length * MONO_GLYPH_EM * LABEL_FONT_SIZE * scale) +
        PHONE_KEY_LABEL_PADDING * 2
      : 0
    out[id] = Math.max(PHONE_KEY_SIZE, text)
  }
  return out
}

function rowWidth(
  ids: readonly PhoneTerminalKeyId[],
  gap: number,
  widths: Record<PhoneTerminalKeyId, number>
): number {
  return ids.reduce((sum, id) => sum + widths[id], 0) + gap * Math.max(ids.length - 1, 0)
}

// The fewest overflowed keys, then a wide Enter, then the widest gap, that fit `room`.
function fitRow(
  keys: readonly PhoneTerminalKeyId[],
  overflowOrder: readonly PhoneTerminalKeyId[],
  room: number,
  widths: Record<PhoneTerminalKeyId, number>
): { row: PhoneTerminalKeyRow; overflow: PhoneTerminalKeyId[]; enter: number; fits: boolean } {
  for (let dropped = 0; dropped <= overflowOrder.length; dropped++) {
    const gone = new Set(overflowOrder.slice(0, dropped))
    const ids = keys.filter((id) => !gone.has(id))
    for (const enter of ids.includes('enter') ? [Math.max(widths.enter, ENTER_WIDE)] : []) {
      for (const gap of GAPS) {
        if (rowWidth(ids, gap, { ...widths, enter }) <= room) {
          return { row: { ids, gap }, overflow: [...gone], enter, fits: true }
        }
      }
    }
    for (const gap of GAPS) {
      if (rowWidth(ids, gap, widths) <= room) {
        return { row: { ids, gap }, overflow: [...gone], enter: widths.enter, fits: true }
      }
    }
  }
  // Narrower than any phone: keep the always-kept keys at full size and let the row overflow its edge.
  const gone = new Set(overflowOrder)
  return {
    row: { ids: keys.filter((id) => !gone.has(id)), gap: GAPS[GAPS.length - 1] },
    overflow: [...overflowOrder],
    enter: widths.enter,
    fits: false
  }
}

export function planPhoneTerminalKeyRows({
  width,
  fontScale
}: {
  width: number
  fontScale: number
}): PhoneTerminalKeyRowsPlan {
  const inset = width >= WIDE_INSET_MIN_WIDTH ? 8 : 4
  const room = width - inset * 2
  const widths = minWidthsFor(fontScale)
  const single = fitRow([...UPPER, ...LOWER], [], room, widths)
  if (single.fits) {
    return {
      rows: [single.row],
      inset,
      minWidths: { ...widths, enter: single.enter },
      overflow: []
    }
  }
  const upper = fitRow(UPPER, UPPER_OVERFLOW, room, widths)
  const lower = fitRow(LOWER, LOWER_OVERFLOW, room, widths)
  return {
    rows: [upper.row, lower.row],
    inset,
    minWidths: { ...widths, enter: lower.enter },
    overflow: [...upper.overflow, ...lower.overflow]
  }
}

/** The keys the rows show, which the ⋯ sheet then leaves out. */
export function phoneTerminalRowKeyIds(plan: PhoneTerminalKeyRowsPlan): ReadonlySet<string> {
  return new Set(plan.rows.flatMap((row) => row.ids))
}

/**
 * The rows for this window, or null to keep the one scrolling row: only the native app on a
 * phone-class window gets them; the page build and tablets keep their layout.
 */
export function phoneTerminalKeyRowsFor({
  os,
  tabletLayout,
  width,
  fontScale
}: {
  os: string
  tabletLayout: boolean
  width: number
  fontScale: number
}): PhoneTerminalKeyRowsPlan | null {
  return os === 'web' || tabletLayout ? null : planPhoneTerminalKeyRows({ width, fontScale })
}
