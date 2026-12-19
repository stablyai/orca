import type {
  ModPaneBoxLayout,
  ModPaneColor,
  ModPaneLength,
  ModPaneSides,
  ModPaneSpace,
  ModPaneTextStyle,
  ModPaneTone
} from './mod-pane-tree-model'

// Reads a plugin's Box and Text props into the panel's own layout and style vocabulary.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function finite(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : null
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return allowed.find((entry) => entry === value) ?? null
}

// Claude Code's theme keys that have a tone in the chat.
const TONES: ReadonlyMap<string, ModPaneTone> = new Map([
  ['text', 'default'],
  ['suggestion', 'accent'],
  ['claude', 'accent'],
  ['permission', 'accent'],
  ['remember', 'accent'],
  ['merged', 'accent'],
  ['planMode', 'accent'],
  ['autoAccept', 'accent'],
  ['bashBorder', 'accent'],
  ['ide', 'accent'],
  ['promptBorder', 'faint'],
  ['userMessageBackground', 'faint'],
  ['inactive', 'faint'],
  ['subtle', 'faint'],
  ['success', 'success'],
  ['diffAdded', 'success'],
  ['diffAddedDimmed', 'success'],
  ['diffAddedWord', 'success'],
  ['error', 'danger'],
  ['diffRemoved', 'danger'],
  ['diffRemovedDimmed', 'danger'],
  ['diffRemovedWord', 'danger'],
  ['warning', 'warning']
])

// Values only: no `url()`, `var()` or a second declaration can pass.
const CSS_COLOR =
  /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgb|hsl)a?\([\d\s.,%/+-]{1,48}\)|[a-z]{3,24})$/i

function color(value: unknown): ModPaneColor | null {
  if (typeof value !== 'string') {
    return null
  }
  const tone = TONES.get(value)
  return tone ? { tone } : CSS_COLOR.test(value) ? { css: value } : null
}

function readSpace(value: unknown): ModPaneSpace | null {
  const step = oneOf(value, ['xs', 'sm', 'md', 'lg', 'xl'] as const)
  if (step) {
    return { step }
  }
  const cells = finite(value, 0, 32)
  return cells === null ? null : { cells }
}

function readLength(value: unknown): ModPaneLength | null {
  if (typeof value === 'string') {
    const match = /^(\d{1,3}(?:\.\d+)?)%$/.exec(value)
    return match ? { percent: Math.min(100, Number(match[1])) } : null
  }
  const cells = finite(value, 0, 400)
  return cells === null ? null : { cells }
}

function readSides(props: Record<string, unknown>, name: 'padding' | 'margin'): ModPaneSides {
  const all = readSpace(props[name])
  const x = readSpace(props[`${name}X`]) ?? all
  const y = readSpace(props[`${name}Y`]) ?? all
  return {
    top: readSpace(props[`${name}Top`]) ?? y,
    right: readSpace(props[`${name}Right`]) ?? x,
    bottom: readSpace(props[`${name}Bottom`]) ?? y,
    left: readSpace(props[`${name}Left`]) ?? x
  }
}

// Claude Code's terminal border styles; any other draws no border, as there.
const BORDER_STYLES = [
  'single',
  'double',
  'round',
  'bold',
  'singleDouble',
  'doubleSingle',
  'classic',
  'arrow',
  'dashed',
  'quote'
] as const

export function readBoxLayout(props: Record<string, unknown>): ModPaneBoxLayout {
  const borderStyle = oneOf(props.borderStyle, BORDER_STYLES)
  const hover = isRecord(props.hover) ? props.hover : null
  return {
    direction:
      oneOf(props.flexDirection, ['row', 'column', 'row-reverse', 'column-reverse'] as const) ??
      'row',
    wrap: oneOf(props.flexWrap, ['nowrap', 'wrap', 'wrap-reverse'] as const),
    grow: finite(props.flexGrow, 0, 100),
    shrink: finite(props.flexShrink, 0, 100),
    alignItems: oneOf(props.alignItems, ['flex-start', 'center', 'flex-end', 'stretch'] as const),
    alignSelf: oneOf(props.alignSelf, ['flex-start', 'center', 'flex-end', 'auto'] as const),
    justifyContent: oneOf(props.justifyContent, [
      'flex-start',
      'center',
      'flex-end',
      'space-between',
      'space-around',
      'space-evenly'
    ] as const),
    gap: readSpace(props.gap),
    columnGap: readSpace(props.columnGap),
    rowGap: readSpace(props.rowGap),
    padding: readSides(props, 'padding'),
    margin: readSides(props, 'margin'),
    width: readLength(props.width),
    height: readLength(props.height),
    minWidth: readLength(props.minWidth),
    minHeight: readLength(props.minHeight),
    border: borderStyle
      ? {
          dashed: borderStyle === 'dashed',
          color: props.borderDimColor === true ? { tone: 'faint' } : color(props.borderColor)
        }
      : null,
    surface: color(props.backgroundColor),
    hover: hover && { surface: color(hover.backgroundColor), border: color(hover.borderColor) },
    place:
      props.position === 'absolute'
        ? {
            top: finite(props.top, -400, 400),
            right: finite(props.right, -400, 400),
            bottom: finite(props.bottom, -400, 400),
            left: finite(props.left, -400, 400)
          }
        : null,
    clips: props.overflow === 'hidden',
    scrollsX: props.overflowX === 'scroll',
    mono: props.mono === true
  }
}

export function readTextStyle(props: Record<string, unknown>): ModPaneTextStyle {
  const wrap = text(props.wrap)
  const maxLines = finite(props.maxLines, 1, 1000)
  return {
    color: props.dimColor === true ? { tone: 'faint' } : color(props.color),
    background: color(props.backgroundColor),
    weight:
      oneOf(props.weight, ['regular', 'medium', 'semibold', 'bold'] as const) ??
      (props.bold === true ? 'semibold' : null),
    size: oneOf(props.size, ['caption', 'footnote', 'body', 'heading', 'title'] as const),
    italic: props.italic === true,
    underline: props.underline === true,
    strikethrough: props.strikethrough === true,
    mono: props.mono === true,
    tabular: props.tabular === true,
    truncate: wrap !== null && wrap !== 'wrap',
    maxLines: maxLines === null ? null : Math.floor(maxLines),
    hover: isRecord(props.hover)
      ? readTextStyle({
          ...props,
          // A colour of its own shows over a dim rest.
          ...(props.hover.color === undefined ? {} : { dimColor: false }),
          ...props.hover,
          hover: undefined
        })
      : null
  }
}

export const PLAIN_STYLE: ModPaneTextStyle = readTextStyle({})

/** The most room an `Image` takes, its columns and rows as a Box's are counted. */
export function readCells(props: Record<string, unknown>): { columns: number; rows: number } {
  return { columns: finite(props.columns, 1, 255) ?? 1, rows: finite(props.rows, 1, 255) ?? 1 }
}
