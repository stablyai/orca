import type { TextStyle, ViewStyle } from 'react-native'
import type {
  ModPaneBoxLayout,
  ModPaneColor,
  ModPaneLength,
  ModPaneSpace,
  ModPaneTextStyle,
  ModPaneTone
} from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import {
  concentricRadius,
  radii,
  spacing,
  type,
  type MobilePalette
} from '../../../theme/mobile-theme'

export const MOD_CELL_WIDTH = 8
export const MOD_CELL_HEIGHT = 16

/** The columns a drawing this wide has. */
export function modColumns(width: number): number {
  return Math.min(1000, Math.max(1, Math.floor(width / MOD_CELL_WIDTH)))
}

/** How a node's parent lays it out, which React Native's own flex defaults differ from CSS on. */
export type ModFlow = 'row' | 'column'

export const modFlowOf = (layout: ModPaneBoxLayout): ModFlow =>
  layout.direction.startsWith('row') ? 'row' : 'column'

const STEPS = {
  xs: spacing.xs,
  sm: spacing.sm,
  md: spacing.md,
  lg: spacing.lg,
  xl: spacing.xl
} as const

function space(value: ModPaneSpace | null): number | undefined {
  return value === null
    ? undefined
    : 'step' in value
      ? STEPS[value.step]
      : value.cells * MOD_CELL_WIDTH
}

function length(value: ModPaneLength | null, cell: number): number | `${number}%` | undefined {
  return value === null ? undefined : 'percent' in value ? `${value.percent}%` : value.cells * cell
}

function at(cells: number | null, cell: number): number | undefined {
  return cells === null ? undefined : cells * cell
}

const TONE_COLORS: Record<ModPaneTone, keyof MobilePalette> = {
  default: 'textPrimary',
  accent: 'accentBlue',
  faint: 'textMuted',
  success: 'statusGreen',
  danger: 'statusRed',
  warning: 'statusAmberText'
}

function inkOf(color: ModPaneColor | null, colors: MobilePalette): string | undefined {
  return color === null ? undefined : 'css' in color ? color.css : colors[TONE_COLORS[color.tone]]
}

function surfaceOf(color: ModPaneColor | null, colors: MobilePalette): string | undefined {
  if (color === null || 'css' in color) {
    return color?.css
  }
  if (color.tone === 'default') {
    return undefined
  }
  // The other tones are #rrggbb: a tenth of the ink tints the ground.
  return color.tone === 'faint' ? colors.chatPanel : `${colors[TONE_COLORS[color.tone]]}1a`
}

function borderOf(color: ModPaneColor | null, colors: MobilePalette): string {
  const plain = color === null || ('tone' in color && /^(default|faint)$/.test(color.tone))
  return (plain ? undefined : inkOf(color, colors)) ?? colors.floatingCardBorder
}

export function modBoxStyle(
  layout: ModPaneBoxLayout,
  { flow, wraps, colors }: { flow: ModFlow; wraps: boolean; colors: MobilePalette }
): ViewStyle {
  const { place, border, padding, margin } = layout
  const surface = surfaceOf(layout.surface, colors)
  return {
    flexDirection: layout.direction,
    flexWrap: layout.wrap ?? (wraps ? 'wrap' : undefined),
    flexGrow: layout.grow ?? undefined,
    // Yoga shrinks a column's children over each other, where CSS stops at their content.
    flexShrink: layout.shrink ?? (flow === 'row' ? 1 : 0),
    alignItems: layout.alignItems ?? undefined,
    alignSelf: layout.alignSelf ?? undefined,
    justifyContent: layout.justifyContent ?? undefined,
    columnGap: space(layout.columnGap ?? layout.gap),
    rowGap: space(layout.rowGap ?? layout.gap),
    width: length(layout.width, MOD_CELL_WIDTH),
    height: length(layout.height, MOD_CELL_HEIGHT),
    minWidth: length(layout.minWidth, MOD_CELL_WIDTH) ?? 0,
    minHeight: length(layout.minHeight, MOD_CELL_HEIGHT),
    maxWidth: '100%',
    paddingTop: space(padding.top),
    paddingRight: space(padding.right),
    paddingBottom: space(padding.bottom),
    paddingLeft: space(padding.left),
    marginTop: space(margin.top),
    marginRight: space(margin.right),
    marginBottom: space(margin.bottom),
    marginLeft: space(margin.left),
    ...(surface === undefined ? null : { backgroundColor: surface }),
    ...(border || surface !== undefined
      ? { borderRadius: concentricRadius(radii.control, spacing.xs) }
      : null),
    ...(border
      ? {
          borderWidth: 1,
          borderStyle: border.dashed ? ('dashed' as const) : ('solid' as const),
          borderColor: borderOf(border.color, colors)
        }
      : null),
    ...(layout.clips ? { overflow: 'hidden' as const } : null),
    ...(place
      ? {
          position: 'absolute' as const,
          top: at(place.top, MOD_CELL_HEIGHT),
          right: at(place.right, MOD_CELL_WIDTH),
          bottom: at(place.bottom, MOD_CELL_HEIGHT),
          left: at(place.left, MOD_CELL_WIDTH)
        }
      : null)
  }
}

const SIZES = {
  caption: type.meta,
  footnote: type.footnote,
  body: type.chatRow,
  heading: { ...type.chatRow, fontWeight: '600' },
  title: type.chatHeading3
} as const satisfies Record<NonNullable<ModPaneTextStyle['size']>, TextStyle>

const WEIGHTS = { regular: '400', medium: '500', semibold: '600', bold: '700' } as const

const ITALIC: TextStyle = { fontStyle: 'italic' }
const TABULAR: TextStyle = { fontVariant: ['tabular-nums'] }

/** Only what the mod set, so nested words keep their parent's look. */
export function modTextStyle(style: ModPaneTextStyle, colors: MobilePalette): TextStyle {
  const color = inkOf(style.color, colors)
  const backgroundColor = surfaceOf(style.background, colors)
  const line =
    style.underline && style.strikethrough
      ? 'underline line-through'
      : style.underline
        ? 'underline'
        : style.strikethrough
          ? 'line-through'
          : null
  return {
    ...(style.size === null ? null : SIZES[style.size]),
    ...(style.weight === null ? null : { fontWeight: WEIGHTS[style.weight] }),
    ...(color === undefined ? null : { color }),
    ...(backgroundColor === undefined ? null : { backgroundColor }),
    ...(style.italic ? ITALIC : null),
    ...(line ? { textDecorationLine: line } : null),
    ...(style.mono ? { fontFamily: type.code.fontFamily } : null),
    ...(style.tabular ? TABULAR : null)
  }
}

export function modTextLines(style: ModPaneTextStyle): number | undefined {
  return style.maxLines ?? (style.truncate ? 1 : undefined)
}
