import type { CSSProperties } from 'react'
import { cn } from '@/lib/class-names'
import type {
  ModPaneBoxLayout,
  ModPaneColor,
  ModPaneLength,
  ModPanePlace,
  ModPaneSides,
  ModPaneSpace,
  ModPaneTextStyle,
  ModPaneTone
} from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'

// A desktop surface's cell, which mods size their rows and pictures by.
export const MOD_CELL_WIDTH = 8
export const MOD_CELL_HEIGHT = 16

type CellVar = `--mod-pane-${'' | 'mono-'}cell-${'width' | 'height'}`

/** What sizes in cells count in. Characters are narrower than a desktop's cell, so a drawing made
 *  of them (`<Box mono>`) counts in its own. */
export function modCellStyle(
  mono: { width: number; height: number } = { width: MOD_CELL_WIDTH, height: MOD_CELL_HEIGHT }
): CSSProperties & Record<CellVar, string> {
  return {
    '--mod-pane-cell-width': `${MOD_CELL_WIDTH}px`,
    '--mod-pane-cell-height': `${MOD_CELL_HEIGHT}px`,
    '--mod-pane-mono-cell-width': `${mono.width}px`,
    '--mod-pane-mono-cell-height': `${mono.height}px`
  }
}

const MONO_CELLS: CSSProperties & Partial<Record<CellVar, string>> = {
  '--mod-pane-cell-width': 'var(--mod-pane-mono-cell-width)',
  '--mod-pane-cell-height': 'var(--mod-pane-mono-cell-height)'
}

const STEP_UNITS: Record<'xs' | 'sm' | 'md' | 'lg' | 'xl', number> = {
  xs: 1,
  sm: 2,
  md: 3,
  lg: 4,
  xl: 6
}

// A cell of spacing is two of the chat's spacing units, which follow its UI size.
function space(value: ModPaneSpace | null): string | undefined {
  if (value === null) {
    return undefined
  }
  const units = 'step' in value ? STEP_UNITS[value.step] : value.cells * 2
  return `calc(var(--spacing) * ${units})`
}

/** A size in the surface's cells, or a share of what holds it. */
export function length(
  value: ModPaneLength | null,
  cell: '--mod-pane-cell-width' | '--mod-pane-cell-height'
): string | undefined {
  if (value === null) {
    return undefined
  }
  return 'percent' in value ? `${value.percent}%` : `calc(var(${cell}) * ${value.cells})`
}

function sides(prefix: 'padding' | 'margin', value: ModPaneSides): CSSProperties {
  return {
    [`${prefix}Top`]: space(value.top),
    [`${prefix}Right`]: space(value.right),
    [`${prefix}Bottom`]: space(value.bottom),
    [`${prefix}Left`]: space(value.left)
  }
}

function placed(place: ModPanePlace): CSSProperties {
  const at = (cells: number | null, axis: 'width' | 'height'): string | undefined =>
    cells === null ? undefined : `calc(var(--mod-pane-cell-${axis}) * ${cells})`
  return {
    position: 'absolute',
    top: at(place.top, 'height'),
    right: at(place.right, 'width'),
    bottom: at(place.bottom, 'height'),
    left: at(place.left, 'width')
  }
}

export function boxStyle(layout: ModPaneBoxLayout): CSSProperties {
  return {
    ...(layout.place && placed(layout.place)),
    ...(layout.mono && MONO_CELLS),
    backgroundColor: cssOf(layout.surface),
    borderColor: cssOf(layout.border?.color ?? null),
    flexDirection: layout.direction,
    flexWrap: layout.wrap ?? undefined,
    flexGrow: layout.grow ?? undefined,
    flexShrink: layout.shrink ?? undefined,
    alignItems: layout.alignItems ?? undefined,
    alignSelf: layout.alignSelf ?? undefined,
    justifyContent: layout.justifyContent ?? undefined,
    // Longhands only: React clearing an absent longhand would also clear a `gap` shorthand.
    columnGap: space(layout.columnGap ?? layout.gap),
    rowGap: space(layout.rowGap ?? layout.gap),
    width: length(layout.width, '--mod-pane-cell-width'),
    height: length(layout.height, '--mod-pane-cell-height'),
    minWidth: length(layout.minWidth, '--mod-pane-cell-width'),
    minHeight: length(layout.minHeight, '--mod-pane-cell-height'),
    ...sides('padding', layout.padding),
    ...sides('margin', layout.margin)
  }
}

export function hoveredLayout(layout: ModPaneBoxLayout): ModPaneBoxLayout {
  const { hover, border } = layout
  return hover === null
    ? layout
    : {
        ...layout,
        surface: hover.surface ?? layout.surface,
        border: border && { ...border, color: hover.border ?? border.color }
      }
}

const toneOf = (color: ModPaneColor | null): ModPaneTone | null =>
  color !== null && 'tone' in color ? color.tone : null
const cssOf = (color: ModPaneColor | null): string | undefined =>
  color !== null && 'css' in color ? color.css : undefined

const TEXT_TONES: Record<ModPaneTone, string> = {
  default: 'text-chat-foreground',
  accent: 'text-(--chat-link)',
  faint: 'text-chat-foreground-faint',
  success: 'text-chat-diff-added',
  danger: 'text-destructive',
  warning: 'text-chat-warning'
}

const SURFACE_TONES: Record<ModPaneTone, string> = {
  default: '',
  accent: 'bg-(--chat-link)/10',
  faint: 'bg-muted',
  success: 'bg-chat-diff-added/10',
  danger: 'bg-destructive/10',
  warning: 'bg-chat-warning/10'
}

const BORDER_TONES: Record<ModPaneTone, string> = {
  default: 'border-border',
  accent: 'border-(--chat-link)',
  faint: 'border-border',
  success: 'border-chat-diff-added',
  danger: 'border-destructive',
  warning: 'border-chat-warning'
}

export function boxClasses({ border, surface }: ModPaneBoxLayout): string {
  const tone = toneOf(surface)
  return cn(
    border && 'rounded-md border',
    border?.dashed && 'border-dashed',
    border && BORDER_TONES[toneOf(border.color) ?? 'default'],
    tone && SURFACE_TONES[tone],
    surface && tone !== 'default' && 'rounded-md'
  )
}

/** The mod's own colors, which no class names. */
export function textColors(style: ModPaneTextStyle): CSSProperties {
  return { color: cssOf(style.color), backgroundColor: cssOf(style.background) }
}

export function textClasses(style: ModPaneTextStyle): string {
  const tone = toneOf(style.color)
  const surface = toneOf(style.background)
  return cn(
    tone && TEXT_TONES[tone],
    surface && SURFACE_TONES[surface],
    style.size === 'caption' && 'text-2xs',
    style.size === 'footnote' && 'text-xs',
    (style.size === 'body' || style.size === 'heading' || style.size === 'title') && 'text-sm',
    (style.size === 'heading' || style.size === 'title') && 'font-semibold',
    style.weight === 'regular' && 'font-normal',
    style.weight === 'medium' && 'font-medium',
    style.weight === 'semibold' && 'font-semibold',
    style.weight === 'bold' && 'font-bold',
    style.italic && 'italic',
    // One class for both: apart, the later would replace the earlier.
    style.underline && style.strikethrough
      ? '[text-decoration-line:underline_line-through]'
      : style.underline
        ? 'underline'
        : style.strikethrough && 'line-through',
    style.mono && 'font-mono',
    style.tabular && 'tabular-nums',
    // Gives up its width first, so a figure beside it never wraps.
    style.truncate && style.maxLines === null && 'shrink-[999] truncate'
  )
}

export function lineClamp(style: ModPaneTextStyle): CSSProperties | undefined {
  return style.maxLines === null
    ? undefined
    : {
        display: '-webkit-box',
        WebkitBoxOrient: 'vertical',
        WebkitLineClamp: style.maxLines,
        overflow: 'hidden'
      }
}
