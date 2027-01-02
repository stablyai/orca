import type { TextStyle } from 'react-native'
import { codeFontFamily } from './mobile-code-font'
import { createListenerSet } from '#shared/collections/listener-set'

// Desktop's main.css tokens per scheme; keep mobile on these instead of introducing inline colors.

export type MobileColorScheme = 'light' | 'dark'

const darkColors = {
  // --background, --sidebar, --secondary, --border
  bgBase: '#0a0a0a',
  bgPanel: '#171717',
  bgRaised: '#262626',
  borderSubtle: 'rgba(255, 255, 255, 0.07)',
  // Hairlines between rows; borderSubtle stays for card edges.
  separator: 'rgba(255, 255, 255, 0.07)',
  editorSurface: '#1e1e1e',
  // Sheets sit a step above the screen, their groups a step above the sheet (the desktop's sidebar and secondary).
  sheetSurface: '#171717',
  sheetGroup: '#262626',
  // A whole screen of a sheet's own groups (MCP servers, a bot's panel).
  panelPage: '#171717',
  // A page of grouped rows (Settings): the screen's own black in dark.
  groupedPage: '#0a0a0a',
  // A translucent grey that reads on any surface: off switches, and chips or picked segments on a sheet group.
  translucentFill: 'rgba(120, 120, 128, 0.36)',
  // --chat-composer-surface painted over --chat-canvas, and --chat-composer-border.
  composerSurface: '#1f1f1f',
  composerBorder: 'rgba(250, 250, 250, 0.09)',
  composerControl: '#262626',
  // A floating card's hairline edge (the answer card), a step stronger than the composer's.
  floatingCardBorder: 'rgba(250, 250, 250, 0.16)',
  // The approval card: a surface clearly off the chat, an inset for the command, filled answer rows,
  // its quieter text, and a Deny label that keeps 4.5:1 on the row fill.
  answerCardSurface: '#2e2e2e',
  answerCardBorder: '#4d4d4d',
  answerCardInset: '#1f1f1f',
  answerCardRow: '#3c3c3c',
  answerCardTextSecondary: '#cdcdcd',
  // An empty field's words on that card: textMuted falls under 4.5:1 there.
  answerCardPlaceholder: '#acacac',
  answerCardDestructiveText: '#ff8080',
  // An unfilled choice's edge on a card, 3:1 against it (WCAG 1.4.11), and the faint fill of the picked one.
  choiceBorder: 'rgba(255, 255, 255, 0.34)',
  choiceSelectedFill: 'rgba(134, 239, 172, 0.08)',
  // A small filled pill on a card (a queued row's Steer): light needs more than bgRaised to read on white.
  cardPillFill: '#262626',
  // A text field's edge, 3:1 on the screen, a sheet and a sheet group (WCAG 1.4.11): desktop's dark --ring.
  inputBorder: '#737373',
  skillToken: '#8ab4f8',
  skillTokenSurface: 'rgba(59, 130, 246, 0.2)',
  // Your own message: --chat-user-surface and --chat-user-border over --chat-canvas, text in --chat-foreground-strong.
  chatUserSurface: '#262626',
  chatUserBorder: 'rgba(250, 250, 250, 0.06)',
  chatForegroundStrong: '#e3e3e3',
  // --chat-canvas: the chat's one ground, under its header, tabs, transcript and composer.
  chatCanvas: '#151515',
  // A box inside a chat or rendered Markdown: bgPanel would vanish on chatCanvas, so dark lifts it to bgRaised.
  chatPanel: '#262626',
  // Markdown's own marks: inline code's tint, a code block's ground, and the bar a quote or a table header draws.
  markdownCodeFill: 'rgba(255, 255, 255, 0.075)',
  markdownCodeBlock: 'rgba(255, 255, 255, 0.045)',
  // That ground laid on chatCanvas, opaque, for the fade where a code block's lines scroll on.
  markdownCodeBlockOnChat: '#202020',
  markdownRule: 'rgba(255, 255, 255, 0.18)',

  // --foreground, --muted-foreground, --chat-foreground-faint
  textPrimary: '#fafafa',
  textSecondary: '#acacac',
  // 4.5:1 on sheetGroup, bgRaised and chatPanel.
  textMuted: '#8f8f8f',

  // --primary: the filled primary-action surface.
  surfaceBright: '#e5e5e5',
  // A list screen's floating create (+) button: the accent, as on Home, since a pale disc glares on the dark page.
  createActionFill: '#3276f2',
  onCreateActionFill: '#ffffff',

  accentBlue: '#3276f2',
  // iOS's switch green, off track and knob.
  switchOn: '#30d158',
  switchOff: 'rgba(120, 120, 128, 0.36)',
  switchKnob: '#ffffff',
  // White text preserves contrast on saturated accent fills.
  onAccent: '#ffffff',

  // --status-success, --status-warning, --destructive
  statusGreen: '#86efac',
  statusAmber: '#eab308',
  // Amber as words: the fill colour is under 4.5:1 on white.
  statusAmberText: '#eab308',
  // Desktop's --agent-working and its emerald done dot; light steps each down to 3:1 or better on white.
  agentWorking: '#eab308',
  agentWorkingTrack: 'rgba(234, 179, 8, 0.25)',
  agentDone: '#10b981',
  // Desktop's --agent-question: something waits on the owner (an item that needs you).
  agentQuestion: '#f97316',
  // The Needs you words in the icon's hue (not desktop's pale orange-300), 7.9:1 on the page; and its 12% fill.
  agentQuestionText: '#ff801f',
  agentQuestionTint: 'rgba(249, 115, 22, 0.12)',
  // A needs-you count: the HIG tab badge's red pill, white figures at 4.5:1, apart from the orange state colour.
  // Paper's Badge status label, danger tone: a soft fill with its own ink.
  failedLabelFill: '#3B1219',
  failedLabelText: '#FF9592',
  // The faint line from a parent workspace down its children.
  lineageRail: '#3a3a3a',
  countBadge: '#e12d33',
  onCountBadge: '#ffffff',
  statusRed: '#ff6568',
  // A problem's icon tile: the status hue at 14%, quieter than any filled state.
  statusRedTint: 'rgba(255, 101, 104, 0.14)',
  statusAmberTint: 'rgba(234, 179, 8, 0.14)',
  // Desktop's --destructive-foreground: dark ink on the light-red dark fill.
  onStatusRed: '#450a0a',
  // Match desktop’s merge CTA fill and text.
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  // Desktop's merged-PR purple (`dark:text-purple-300`).
  statusPurple: '#d8b4fe',
  gitDecorationAdded: '#81b88b',
  gitDecorationDeleted: '#c74e39',
  gitDecorationModified: '#e2c08d',
  // GitHub's (Primer) diff colours, used by every phone diff: row ground, line-number cell over it,
  // the +/− sign, unchanged line numbers, and the blue "unchanged lines" fold band.
  diffAddedBg: 'rgba(46, 160, 67, 0.15)',
  diffDeletedBg: 'rgba(248, 81, 73, 0.13)',
  diffAddedGutter: 'rgba(63, 185, 80, 0.3)',
  diffDeletedGutter: 'rgba(248, 81, 73, 0.3)',
  diffAddedSign: '#3fb950',
  diffDeletedSign: '#f85149',
  diffLineNumber: '#6e7681',
  diffFoldBg: 'rgba(56, 139, 253, 0.1)',
  diffFoldGutter: 'rgba(56, 139, 253, 0.22)',
  diffFoldText: '#4493f8',
  // Desktop's `--chat-diff-*`: decoration mixed toward foreground for tinted rows.
  chatDiffAdded: '#a5ccac',
  chatDiffRemoved: '#d68273',
  // Desktop's `--diff-*-background` and `--diff-*-emphasis`, for a bot's changed lines.
  textDiffAddedBg: 'rgba(129, 184, 139, 0.16)',
  textDiffRemovedBg: 'rgba(199, 78, 57, 0.18)',
  textDiffAddedWord: 'rgba(129, 184, 139, 0.2)',
  textDiffRemovedWord: 'rgba(199, 78, 57, 0.2)',

  // GitHub's Primer dark syntax palette (prettylights); type is its built-in orange, tag covers keys and tag names.
  syntaxComment: '#8b949e',
  syntaxKeyword: '#ff7b72',
  syntaxString: '#a5d6ff',
  syntaxNumber: '#79c0ff',
  syntaxType: '#ffa657',
  syntaxFunction: '#d2a8ff',
  syntaxVariable: '#ffa657',
  syntaxMeta: '#79c0ff',
  syntaxTag: '#7ee787',

  // Terminal WebView background (Tokyonight) — separate from app chrome
  terminalBg: '#1a1b26'
}

export type MobilePalette = { readonly [K in keyof typeof darkColors]: string }

const lightColors: MobilePalette = {
  bgBase: '#ffffff',
  bgPanel: '#fafafa',
  bgRaised: '#f5f5f5',
  borderSubtle: '#e5e5e5',
  separator: '#d4d4d4',
  editorSurface: '#ffffff',
  // Light inverts it: a grey sheet under white groups, as iOS does.
  sheetSurface: '#f5f5f5',
  sheetGroup: '#ffffff',
  // Grey under white groups, as iOS does; on white the groups vanish.
  panelPage: '#f5f5f5',
  groupedPage: '#f5f5f5',
  translucentFill: 'rgba(120, 120, 128, 0.16)',
  composerSurface: '#ffffff',
  composerBorder: 'rgba(10, 10, 10, 0.11)',
  composerControl: '#f5f5f5',
  floatingCardBorder: 'rgba(10, 10, 10, 0.14)',
  answerCardSurface: '#ffffff',
  answerCardBorder: 'rgba(10, 10, 10, 0.22)',
  answerCardInset: '#f5f5f5',
  answerCardRow: '#ececec',
  answerCardTextSecondary: '#404040',
  answerCardPlaceholder: '#696969',
  answerCardDestructiveText: '#c10012',
  choiceBorder: 'rgba(0, 0, 0, 0.44)',
  choiceSelectedFill: 'rgba(20, 118, 56, 0.06)',
  cardPillFill: 'rgba(120, 120, 128, 0.16)',
  // Desktop's light --ring (#a1a1a1) is under 3:1 on white, so both schemes share the dark one.
  inputBorder: '#737373',
  skillToken: '#1d4ed8',
  skillTokenSurface: 'rgba(59, 130, 246, 0.12)',
  chatUserSurface: '#f5f5f5',
  chatUserBorder: 'rgba(10, 10, 10, 0.07)',
  chatForegroundStrong: '#1e1e1e',
  chatCanvas: '#ffffff',
  chatPanel: '#fafafa',
  markdownCodeFill: 'rgba(0, 0, 0, 0.055)',
  markdownCodeBlock: '#f6f6f6',
  markdownCodeBlockOnChat: '#f6f6f6',
  markdownRule: 'rgba(0, 0, 0, 0.16)',

  textPrimary: '#0a0a0a',
  textSecondary: '#525252',
  textMuted: '#696969',

  surfaceBright: '#171717',
  createActionFill: '#171717',
  onCreateActionFill: '#ffffff',

  accentBlue: '#225be3',
  switchOn: '#34c759',
  switchOff: 'rgba(120, 120, 128, 0.22)',
  switchKnob: '#ffffff',
  onAccent: '#ffffff',

  statusGreen: '#147638',
  statusAmber: '#ca8a04',
  statusAmberText: '#a16207',
  agentWorking: '#a16207',
  agentWorkingTrack: 'rgba(161, 98, 7, 0.25)',
  agentDone: '#147638',
  agentQuestion: '#ea580c',
  agentQuestionText: '#c2410c',
  agentQuestionTint: 'rgba(234, 88, 12, 0.12)',
  failedLabelFill: '#FEEBEC',
  failedLabelText: '#CE2C31',
  lineageRail: '#cfcfcf',
  countBadge: '#e12d33',
  onCountBadge: '#ffffff',
  statusRed: '#e40014',
  statusRedTint: 'rgba(228, 0, 20, 0.1)',
  statusAmberTint: 'rgba(202, 138, 4, 0.12)',
  onStatusRed: '#ffffff',
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  statusPurple: '#9333ea',
  gitDecorationAdded: '#587c0c',
  gitDecorationDeleted: '#ad0707',
  gitDecorationModified: '#895503',
  diffAddedBg: '#dafbe1',
  diffDeletedBg: '#ffebe9',
  diffAddedGutter: '#aceebb',
  diffDeletedGutter: '#ffcecb',
  diffAddedSign: '#1a7f37',
  diffDeletedSign: '#cf222e',
  diffLineNumber: '#6e7781',
  diffFoldBg: '#ddf4ff',
  diffFoldGutter: 'rgba(84, 174, 255, 0.4)',
  diffFoldText: '#0969da',
  chatDiffAdded: '#415a0b',
  chatDiffRemoved: '#7c0808',
  textDiffAddedBg: 'rgba(88, 124, 12, 0.13)',
  textDiffRemovedBg: 'rgba(173, 7, 7, 0.11)',
  textDiffAddedWord: 'rgba(88, 124, 12, 0.15)',
  textDiffRemovedWord: 'rgba(173, 7, 7, 0.15)',

  // GitHub's Primer light syntax palette (prettylights).
  syntaxComment: '#59636e',
  syntaxKeyword: '#cf222e',
  syntaxString: '#0a3069',
  syntaxNumber: '#0550ae',
  syntaxType: '#953800',
  syntaxFunction: '#8250df',
  syntaxVariable: '#953800',
  syntaxMeta: '#0550ae',
  syntaxTag: '#116329',

  terminalBg: '#1a1b26'
}

let palettes: Record<MobileColorScheme, MobilePalette> = { dark: darkColors, light: lightColors }

/**
 * The iPhone Duo shows two pages and its side strip at once, so there every page stands on one ground.
 * Called before the first render: styles built from a palette are kept.
 */
export function applyOneGround(): void {
  palettes = {
    dark: {
      ...darkColors,
      chatCanvas: darkColors.bgBase,
      panelPage: darkColors.bgBase,
      markdownCodeBlockOnChat: '#151515'
    },
    // As in dark, grey groups on the page's own ground, or a grey list stands beside a white chat.
    light: {
      ...lightColors,
      groupedPage: lightColors.bgBase,
      panelPage: lightColors.bgBase,
      sheetSurface: lightColors.bgBase,
      sheetGroup: lightColors.bgRaised
    }
  }
}

export function paletteForScheme(scheme: MobileColorScheme): MobilePalette {
  return palettes[scheme]
}

let currentScheme: MobileColorScheme = 'dark'
const schemeListeners = createListenerSet()

export function getMobileColorScheme(): MobileColorScheme {
  return currentScheme
}

// For event handlers and effects; render code reads useMobileColors() so React Compiler sees the dependency.
export function getMobilePalette(): MobilePalette {
  return palettes[currentScheme]
}

export function applyMobileColorScheme(scheme: MobileColorScheme): void {
  if (scheme === currentScheme) {
    return
  }
  currentScheme = scheme
  schemeListeners.notify()
}

export const subscribeMobileColorScheme = schemeListeners.subscribe

export const spacing = {
  /** Between quiet lines that read as one list (item lines in a chat). */
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  xsm: 6,
  lg: 16,
  lgx: 20,
  xl: 24,
  xxl: 32
} as const

// Pages and grouped lists share one left edge: text in a group sits at groupInset + the row's padding.
export const layout = {
  screenInset: spacing.lg,
  groupInset: spacing.lg
} as const

// Shapes by role, on iOS 27's measurements where it has the same part, and concentric nesting.
export const radii = {
  /** Every button with a label or an icon: a capsule, as wide as its words. */
  button: 999,
  /** Rows on one surface, as in Settings. */
  group: 26,
  /** A dropdown menu. */
  menu: 32,
  /** A sheet shorter than the screen, and an alert. */
  sheet: 38,
  alert: 34,
  /** Square things you tap or type in: multi-line fields, key caps, small tiles. */
  control: 12,
  /** Labels and round buttons: badges, chips, status pills, dots, avatars, and the composer's own buttons. */
  pill: 999,
  /** Everything that holds content: cards, groups, sheets, banners, code boxes, multi-line boxes, menus. */
  surface: 16,
  /** Layers floating over content: the composer box and dialogs. */
  floating: 24,
  /** Square icon tiles. */
  tile: 10,
  /** Inline code, check squares and tiny icons. */
  mark: 4
} as const

/** A shape inside another keeps its curve parallel to the parent's: the parent radius minus the gap between them. */
export function concentricRadius(parentRadius: number, inset: number): number {
  return Math.max(radii.mark, parentRadius - inset)
}

// One size, leading and weight per text role; colour stays at the call site. rowTitle's weight comes from the row.
export const type = {
  pageTitle: { fontSize: 25, lineHeight: 31, fontWeight: '700', letterSpacing: -0.3 },
  homeTabTitle: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -0.4 },
  detailTitle: { fontSize: 19, lineHeight: 25, fontWeight: '600', letterSpacing: -0.2 },
  navTitle: { fontSize: 17, lineHeight: 21, fontWeight: '600' },
  navSubtitle: { fontSize: 13, lineHeight: 17, fontWeight: '400' },
  /** Done takes fontWeight 600. */
  navAction: { fontSize: 17, lineHeight: 21, fontWeight: '400' },
  sectionHeader: { fontSize: 14, lineHeight: 19, fontWeight: '500' },
  sectionHeaderProminent: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  /** iOS's body and subheadline, as its own lists use. */
  rowTitle: { fontSize: 17, lineHeight: 22 },
  rowSubtitle: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  rowValue: { fontSize: 17, lineHeight: 22, fontWeight: '400' },
  meta: { fontSize: 13, lineHeight: 17, fontWeight: '400', fontVariant: ['tabular-nums'] },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '400' },
  chatBody: { fontSize: 17, lineHeight: 24, fontWeight: '400' },
  /** Update, mail, tool and working rows in a chat. */
  chatRow: { fontSize: 15, lineHeight: 21, fontWeight: '400' },
  chatMeta: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
  /** Chat Markdown headings; `##` is detailTitle. */
  chatHeading1: { fontSize: 21, lineHeight: 27, fontWeight: '600', letterSpacing: -0.2 },
  chatHeading3: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  footnote: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
  badge: { fontSize: 11, lineHeight: 13, fontWeight: '600', letterSpacing: 0.1 },
  countBadge: { fontSize: 12, lineHeight: 16, fontWeight: '500', fontVariant: ['tabular-nums'] },
  /** Measured on iOS 27's own tab bar. */
  tabLabel: { fontSize: 10, lineHeight: 12, fontWeight: '600', letterSpacing: 0.1 },
  button: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  buttonCompact: { fontSize: 14, lineHeight: 19, fontWeight: '600' },
  /** Placeholders take the same role. */
  field: { fontSize: 17, lineHeight: 23, fontWeight: '400' },
  code: { fontSize: 15, lineHeight: 21, fontFamily: codeFontFamily },
  codeDense: { fontSize: 13, lineHeight: 19, fontFamily: codeFontFamily },
  emptyTitle: { fontSize: 18, lineHeight: 23, fontWeight: '600', letterSpacing: -0.2 },
  emptyBody: { fontSize: 16, lineHeight: 21, fontWeight: '400' }
} as const satisfies Record<string, TextStyle>

/** @deprecated use type.* */
export const typography = {
  titleSize: 19,
  bodySize: 15,
  metaSize: 13,
  monoFamily: codeFontFamily
} as const

// One press and one disabled look for every control; fills on press use colors.translucentFill.
export const feedback = {
  pressedOpacity: 0.7,
  disabledOpacity: 0.4
} as const

/** The pressed look for a button: `style={({ pressed }) => [styles.button, pressed && pressedStyle]}`. */
export const pressedStyle = { opacity: feedback.pressedOpacity } as const
