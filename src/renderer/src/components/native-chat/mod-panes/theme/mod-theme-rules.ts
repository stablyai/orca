import { isPlainRecord } from '#shared/validation/plain-record'
import { over, type Rgba } from '#shared/color/rgba-contrast'
import { finite, oneOf } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-props'
import { leastContrast, modThemeCss, readModThemeColor } from './mod-theme-color'
import { readModThemeFill } from './mod-theme-fill'
import type { ModThemePalette } from './mod-theme-palette'

type Declarations = Record<string, string>
type Rule = Record<string, unknown>

/** What every rule is drawn over. `open`: a backdrop, where any color may be behind the words. */
export type ModThemeSetting = { palette: ModThemePalette; canvas: Rgba; open: boolean }

const FONTS = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  serif: 'ui-serif, Georgia, "Times New Roman", serif',
  mono: 'var(--chat-code-font-family, ui-monospace), monospace',
  code: 'var(--chat-code-font-family, ui-monospace), monospace',
  cursive: '"Segoe Print", "Bradley Hand", "Comic Neue", cursive'
} as const
const WEIGHTS = { regular: '400', medium: '500', semibold: '600', bold: '700' } as const
const MIN_CONTRAST = 3

function wordColor(color: string): Declarations {
  return { color, '--chat-foreground': color, '--chat-foreground-strong': color }
}

function typeDeclarations(rule: Rule): Declarations {
  const font = oneOf(Array.isArray(rule.fontFamily) ? rule.fontFamily[0] : null, [
    'sans',
    'serif',
    'mono',
    'code',
    'cursive'
  ] as const)
  const weight = oneOf(rule.fontWeight, ['regular', 'medium', 'semibold', 'bold'] as const)
  const size = finite(rule.fontSize, 11, 28)
  const line = finite(rule.lineHeight, 12, 48)
  const letters = finite(rule.letterSpacing, -1, 4)
  return {
    ...(font && { 'font-family': FONTS[font] }),
    ...(weight && { 'font-weight': WEIGHTS[weight] }),
    ...(typeof rule.italic === 'boolean' && { 'font-style': rule.italic ? 'italic' : 'normal' }),
    ...(letters !== null && { 'letter-spacing': `${letters}px` }),
    // The chat's own text steps, which its Markdown reads.
    ...(size !== null && { 'font-size': `${size}px`, '--text-sm': `${size}px` }),
    ...(line !== null && {
      'line-height': `${line}px`,
      '--text-sm--line-height': `${line}px`,
      '--chat-line-height': `${line}px`,
      '--chat-prose-line-height': `${line}px`
    })
  }
}

function paddingDeclarations(rule: Rule): Declarations {
  const read = (...values: unknown[]): number | null =>
    finite(
      values.find((value) => typeof value === 'number'),
      0,
      48
    )
  const sides = {
    top: read(rule.paddingTop, rule.paddingY, rule.padding),
    right: read(rule.paddingRight, rule.paddingX, rule.padding),
    bottom: read(rule.paddingBottom, rule.paddingY, rule.padding),
    left: read(rule.paddingLeft, rule.paddingX, rule.padding)
  }
  return Object.fromEntries(
    Object.entries(sides).flatMap(([side, value]) =>
      value === null ? [] : [[`padding-${side}`, `${value}px`]]
    )
  )
}

function shapeDeclarations(rule: Rule, palette: ModThemePalette): Declarations {
  const corners = Array.isArray(rule.radius) ? rule.radius.slice(0, 4) : [rule.radius]
  const radius = corners.map((corner) => finite(corner, 0, 64))
  const border = readModThemeColor(rule.borderColor, palette)
  const width = finite(rule.borderWidth, 0, 8) ?? (border ? 1 : null)
  const shadow = isPlainRecord(rule.shadow) ? rule.shadow : null
  const shade = shadow && readModThemeColor(shadow.color, palette)
  return {
    ...(radius.every((corner) => corner !== null) && {
      'border-radius': radius.map((corner) => `${corner}px`).join(' ')
    }),
    ...(width !== null && { 'border-width': `${width}px`, 'border-style': 'solid' }),
    ...(border && { 'border-color': modThemeCss(border) }),
    ...(shadow &&
      shade && {
        'box-shadow': `${finite(shadow.x, -16, 16) ?? 0}px ${finite(shadow.y, -16, 16) ?? 0}px ${finite(shadow.blur, 0, 32) ?? 0}px ${modThemeCss(shade)}`
      }),
    ...(rule.shadow === 'none' && { 'box-shadow': 'none' }),
    ...paddingDeclarations(rule)
  }
}

/** The rule's colors, or none where its words could not be read on what is behind them. */
function colorDeclarations(rule: Rule, { palette, canvas, open }: ModThemeSetting): Declarations {
  const ground = readModThemeColor(rule.backgroundColor, palette)
  const fill = readModThemeFill(rule.fill, palette)
  const grounds = [...(ground && ground[3] > 0 ? [ground] : []), ...(fill?.colors ?? [])]
  const named = readModThemeColor(rule.color, palette)
  const onCanvas = grounds.length === 0
  if (onCanvas && named === null) {
    return {}
  }
  const opaque = grounds.some((color) => color[3] >= 0.9)
  if (open && !opaque && named !== null) {
    return {}
  }
  const behind = onCanvas ? [canvas] : grounds
  const readable = (ink: Rgba): number => leastContrast(ink, behind, canvas)
  const black: Rgba = [23, 23, 23, 1]
  const white: Rgba = [250, 250, 250, 1]
  const ink = named ?? (readable(black) >= readable(white) ? black : white)
  if (readable(ink) < MIN_CONTRAST) {
    return {}
  }
  return {
    ...wordColor(modThemeCss(ink)),
    ...(ground && { 'background-color': modThemeCss(ground) }),
    ...(fill &&
      (fill.slice === null
        ? {
            'background-image': fill.image,
            'background-size': fill.size,
            'background-repeat': fill.repeat
          }
        : {
            'background-color': 'transparent',
            'border-style': 'solid',
            'border-width': '0',
            'border-image-source': fill.image,
            'border-image-slice': `${fill.slice.insets.join(' ')} fill`,
            'border-image-width': fill.slice.insets.map((inset) => `${inset}px`).join(' '),
            'border-image-repeat': fill.slice.tiles ? 'round' : 'stretch'
          }))
  }
}

/** What a heading in a message is drawn on: the message's own ground where its colors were taken. */
function headingDeclarations(heading: Rule, message: Rule, setting: ModThemeSetting): Declarations {
  const { palette, canvas, open } = setting
  const ground = readModThemeColor(message.backgroundColor, palette)
  const fill = readModThemeFill(message.fill, palette)
  const taken = Object.keys(colorDeclarations(message, setting)).length > 0
  const grounds = taken
    ? [...(ground && ground[3] > 0 ? [ground] : []), ...(fill?.colors ?? [])]
    : []
  const colors = (grounds.length === 0 ? [canvas] : grounds).map((color) =>
    colorDeclarations(heading, {
      palette,
      canvas: over(color, canvas),
      open: open && !grounds.some((each) => each[3] >= 0.9)
    })
  )
  const [first = {}] = colors
  return {
    ...typeDeclarations(heading),
    // Colors that hold on only some of the message's grounds leave it the message's own.
    ...(colors.every(({ color }) => color !== undefined && color === first.color) ? first : {})
  }
}

function block(selector: string, declarations: Declarations): string {
  const body = Object.entries(declarations)
    .map(([name, value]) => `${name}:${value}`)
    .join(';')
  return body ? `${selector}{${body}}\n` : ''
}

// Every list length a message part may have divides this.
export const MOD_THEME_LOOKS = 12

/** Which of a part's rules a message takes, the same one each time it is drawn. */
export function modThemeLook(messageId: string): number {
  let hash = 0
  for (const character of messageId) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0
  }
  return hash % MOD_THEME_LOOKS
}

const PARTS = {
  UserMessage: { selector: '[data-native-chat-look="user"]', tilts: 3 },
  // A reply can be as long as the page, where more than this swings its far end out of line.
  AssistantMessage: { selector: '[data-native-chat-look="reply"]', tilts: 1 }
} as const

/** The theme's `style` as CSS under `scope`. Only values read and bounded here reach the sheet. */
export function modThemeStyleSheet(
  style: unknown,
  setting: ModThemeSetting,
  messages: ReadonlySet<string>,
  scope: string
): string {
  const rules = isPlainRecord(style) ? style : {}
  const { palette } = setting
  const ruleOf = (value: unknown): Rule => (isPlainRecord(value) ? value : {})
  const words = ruleOf(rules.Text)
  const heading = ruleOf(rules.Heading)
  const sheets = Object.entries(PARTS).map(([part, { selector, tilts }]) => {
    const kind = part === 'UserMessage' ? 'user' : 'assistant'
    const given = rules[part]
    const own: Rule[] = (Array.isArray(given) ? given.slice(0, 4) : [given]).map(ruleOf)
    const tokens: Rule = {
      ...(messages.has(`bg-${kind}-message`) && { backgroundColor: `bg-${kind}-message` }),
      ...(messages.has(`text-${kind}-message`) && { color: `text-${kind}-message` })
    }
    return own
      .map((rule, index) => {
        const looks = Array.from({ length: MOD_THEME_LOOKS }, (_, look) => look)
          .filter((look) => look % own.length === index)
          .map((look) => `[data-native-chat-look-turn="${look}"]`)
        const which = own.length > 1 ? `:is(${looks.join(',')})` : ''
        const merged = { ...words, ...(Object.keys(rule).length === 0 ? tokens : {}), ...rule }
        const tilt = finite(rule.rotate, -tilts, tilts)
        const message = `${scope} ${selector}${which}`
        return [
          block(message, {
            ...typeDeclarations(merged),
            ...shapeDeclarations(rule, palette),
            ...colorDeclarations(merged, setting),
            ...(tilt !== null && { rotate: `${tilt}deg` })
          }),
          block(`${message} :is(h1,h2,h3,h4,h5,h6)`, headingDeclarations(heading, merged, setting))
        ].join('')
      })
      .join('')
  })
  const tool = ruleOf(rules.ToolUse)
  return [
    ...sheets,
    block(`${scope} [data-native-chat-look="tool"]`, {
      ...typeDeclarations({ fontFamily: tool.fontFamily }),
      ...shapeDeclarations(tool, palette),
      ...colorDeclarations(tool, setting)
    })
  ].join('')
}
