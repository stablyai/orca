import { contrastRatio, hexToRgb, type Rgba } from '../../../../../../shared/color/rgba-contrast'
import { isRecord } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-props'

export type ModThemeMode = 'light' | 'dark'

/** A theme's colors for one mode, by the names its ground and style rules use. */
export type ModThemePalette = {
  mode: ModThemeMode
  colorOf: (name: string) => Rgba | null
}

// The design-system token each name reads, in light and in dark.
const PAIRS: Record<string, readonly [string, string]> = {
  'surface-0': ['gray-20', 'gray-900'],
  'surface-1': ['gray-10', 'gray-850'],
  'surface-2': ['gray-0', 'gray-830'],
  'surface-3': ['gray-0', 'gray-800'],
  'text-primary': ['gray-900', 'gray-50'],
  'text-secondary': ['gray-600', 'gray-200'],
  'text-muted': ['gray-400', 'gray-400'],
  'fill-primary': ['gray-900', 'gray-0'],
  'on-primary': ['gray-0', 'gray-900'],
  'text-danger': ['role-danger-600', 'role-danger-250']
}
const FAINT: Record<string, readonly [string, number]> = {
  border: ['text-primary', 0.1],
  'border-strong': ['text-primary', 0.18],
  'border-stronger': ['text-primary', 0.4],
  'text-disabled': ['text-primary', 0.45]
}
const MESSAGE_FALLBACKS: Record<string, string> = {
  'bg-user-message': 'surface-2',
  'bg-assistant-message': 'surface-2',
  'text-user-message': 'text-primary',
  'text-assistant-message': 'text-primary'
}

// What a theme leaves out: a neutral ground near Orca's own in each mode.
const NEUTRAL: Record<ModThemeMode, Record<string, string>> = {
  light: {
    'gray-0': '#ffffff',
    'gray-10': '#fbfbfb',
    'gray-20': '#ffffff',
    'gray-400': '#6f6f6f',
    'gray-600': '#525252',
    'gray-900': '#171717'
  },
  dark: {
    'gray-0': '#ffffff',
    'gray-50': '#fafafa',
    'gray-200': '#d4d4d4',
    'gray-400': '#a1a1a1',
    'gray-800': '#2e2e2e',
    'gray-830': '#262626',
    'gray-850': '#1f1f1f',
    'gray-900': '#171717'
  }
}
const ROLE_HUES: Record<string, readonly [string, string]> = {
  accent: ['#1d5fc2', '#8ab8ff'],
  danger: ['#b3261e', '#ff9d95'],
  success: ['#1f7a3d', '#7fd99a'],
  warning: ['#8a5a00', '#f0c060'],
  pro: ['#6a46b8', '#c3a8ff']
}

/** A theme names the keys, so `constructor` and the like must find nothing. */
function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

function roleColor(
  [part, role]: [string, string],
  token: (name: string) => Rgba | null,
  mode: ModThemeMode
): Rgba | null {
  const hues = own(ROLE_HUES, role)
  if (!hues) {
    return null
  }
  const plain = hexToRgb(hues[mode === 'light' ? 0 : 1])
  const faded = (alpha: number): Rgba => {
    const [r, g, b] = token(`role-${role}-450`) ?? plain
    return [r, g, b, alpha]
  }
  switch (part) {
    case 'text':
      return token(`role-${role}-${mode === 'light' ? 600 : 300}`) ?? plain
    case 'fill':
      return token(`role-${role}-fill`) ?? plain
    case 'on':
      return token(`role-${role}-on`) ?? hexToRgb(mode === 'light' ? '#ffffff' : '#171717')
    case 'bg':
      return faded(0.12)
    case 'border':
      return faded(0.22)
    default:
      return null
  }
}

function paletteOf(mode: ModThemeMode, inputs: Record<string, unknown>): ModThemePalette {
  const token = (name: string): Rgba | null => {
    const value = inputs[name]
    return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? hexToRgb(value) : null
  }
  const colorOf = (name: string): Rgba | null => {
    const pair = own(PAIRS, name)
    if (pair) {
      const input = pair[mode === 'light' ? 0 : 1]
      const neutral = NEUTRAL[mode][input]
      const drawn = token(input) ?? (neutral ? hexToRgb(neutral) : null)
      if (drawn) {
        return drawn
      }
    }
    const faint = own(FAINT, name)
    if (faint) {
      const base = colorOf(faint[0])
      return base && [base[0], base[1], base[2], faint[1]]
    }
    const message = own(MESSAGE_FALLBACKS, name)
    if (message) {
      return token(name) ?? colorOf(message)
    }
    const role = /^(text|fill|bg|on|border)-([a-z]+)$/.exec(name)
    return role?.[1] && role[2] ? roleColor([role[1], role[2]], token, mode) : null
  }
  return { mode, colorOf }
}

/** Orca's own neutral colors in one mode. */
export function plainModThemePalette(mode: ModThemeMode): ModThemePalette {
  return paletteOf(mode, {})
}

const TEXT_MINIMUMS = [
  ['text-primary', 4.5],
  ['text-secondary', 4.5],
  ['text-muted', 3]
] as const

/** Claude Code's own rule: a palette whose text can't be read is refused whole. */
function isReadable({ colorOf }: ModThemePalette): boolean {
  return ['surface-0', 'surface-1', 'surface-2', 'surface-3'].every((surface) =>
    TEXT_MINIMUMS.every(([text, minimum]) => {
      const ink = colorOf(text)
      const ground = colorOf(surface)
      return ink !== null && ground !== null && contrastRatio(ink, ground) >= minimum
    })
  )
}

export type ModThemeColors = {
  palette: ModThemePalette
  /** The theme changes the chat's own colors, rather than only drawing on them. */
  paints: boolean
  /** Message colors the theme gives, which apply where no style rule does. */
  messages: ReadonlySet<string>
}

/** The theme's colors in the mode it shows in; `appMode` is the one the chat is in without it. */
export function readModThemeColors(
  theme: Record<string, unknown>,
  appMode: ModThemeMode
): ModThemeColors {
  const colors = isRecord(theme.colors) && isRecord(theme.colors.inputs) ? theme.colors.inputs : {}
  const light = isRecord(colors.light) ? colors.light : null
  const dark = isRecord(colors.dark) ? colors.dark : null
  const named = theme.overrideColorScheme
  const mode: ModThemeMode =
    named === 'light' || named === 'dark'
      ? named
      : light && !dark
        ? 'light'
        : dark && !light
          ? 'dark'
          : appMode
  const inputs = mode === 'light' ? light : dark
  const painted = inputs ? paletteOf(mode, inputs) : null
  const messages = new Set(
    Object.keys(MESSAGE_FALLBACKS).filter((name) => inputs && Object.hasOwn(inputs, name))
  )
  return painted && isReadable(painted)
    ? { palette: painted, paints: true, messages }
    : { palette: plainModThemePalette(mode), paints: mode !== appMode, messages: new Set() }
}
