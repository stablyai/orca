import type { Grammar } from 'shiki/core'
import type { StateStack } from 'shiki/textmate'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { customHighlightLanguage, resolveHighlightLanguageKey } from './custom-highlight-languages'
import {
  COLD_GRAMMAR_LINE_ATTEMPTS,
  createTextMateCore,
  tokenizeLineWithinLimits,
  type TextMateCore
} from './textmate-core'
import { withVueTemplateInjections } from './vue-template-injections'

export type SyntaxToken = {
  content: string
  offset: number
  /** Undefined where the theme uses its default text color, so the surface's own color shows. */
  light: string | undefined
  dark: string | undefined
  /** `SYNTAX_FONT_STYLE` bits; each theme formats on its own. */
  lightFontStyle: number
  darkFontStyle: number
}

export const SYNTAX_FONT_STYLE = { italic: 1, bold: 2, underline: 4, strikethrough: 8 } as const

/**
 * `ok`: every line is colored. `degraded`: a line was too long or too slow, so
 * it and every later line of the document stay plain. `failed`: the grammar
 * threw, so the code stays plain.
 */
export type SyntaxHighlightOutcome = 'ok' | 'degraded' | 'failed'

/** Opaque: where a document's highlighting stopped, to continue it after its last line. */
export type SyntaxHighlightState = ResumeState

export type SyntaxHighlightResult = {
  lines: SyntaxToken[][]
  state: SyntaxHighlightState
  outcome: SyntaxHighlightOutcome
}

/** Continue code after state’s previous text, producing both VS Code Light+/Dark+ token styles. */
export type SyntaxHighlighter = (
  code: string,
  state?: SyntaxHighlightState
) => SyntaxHighlightResult

/** `unsupported`: no grammar for the language. `failed`: the grammar could not load. */
export type SyntaxLanguageStatus = 'ready' | 'unsupported' | 'failed'

const THEMES = { light: 'light-plus', dark: 'dark-plus' } as const
const MAX_LOAD_ATTEMPTS = 3
const LOAD_RETRY_DELAY_MS = 2000
// Arbitrary fence labels must not grow the table without limit.
const MAX_PENDING_LANGUAGES = 256

type ThemeStacks = { light: StateStack; dark: StateStack }

class ResumeState {
  /** `stacks` is null once the document degraded; it never resumes coloring after that. */
  constructor(
    readonly grammar: Grammar | null,
    readonly stacks: ThemeStacks | null
  ) {}
}

const DEGRADED = new ResumeState(null, null)

type PendingLanguage =
  | { status: 'loading'; promise: Promise<SyntaxLanguageStatus>; attempts: number }
  | { status: 'unsupported' }
  | { status: 'failed'; attempts: number; retryAt: number }

// Only catalogue names reach this map, so it is bounded by the catalogue.
const readyLanguages = new Map<string, SyntaxHighlighter>()
const pendingLanguages = new BoundedMap<string, PendingLanguage>({
  maxEntries: MAX_PENDING_LANGUAGES
})
let highlighterPromise: Promise<TextMateCore> | undefined
let loadFailureLogged = false

function loadHighlighter(): Promise<TextMateCore> {
  highlighterPromise ??= createTextMateCore([
    import('shiki/themes/light-plus.mjs'),
    import('shiki/themes/dark-plus.mjs')
  ]).catch((error: unknown) => {
    highlighterPromise = undefined
    throw error
  })
  return highlighterPromise
}

function plainLine(line: string, offset: number): SyntaxToken[] {
  return line
    ? [
        {
          content: line,
          offset,
          light: undefined,
          dark: undefined,
          lightFontStyle: 0,
          darkFontStyle: 0
        }
      ]
    : []
}

function splitLines(code: string): { line: string; offset: number }[] {
  let offset = 0
  return code.split(/\r?\n/).map((line) => {
    const start = offset
    offset = code.indexOf('\n', start + line.length) + 1
    return { line, offset: start }
  })
}

function plainResult(code: string, outcome: SyntaxHighlightOutcome): SyntaxHighlightResult {
  return {
    lines: splitLines(code).map(({ line, offset }) => plainLine(line, offset)),
    state: DEGRADED,
    outcome
  }
}

type ThemeTokens = { starts: number[]; colors: (string | undefined)[]; styles: number[] }

const warmGrammars = new WeakSet<Grammar>()

/** Tokenizes in one theme up to the first line that is too long or too slow. */
function tokenizeWithTheme(
  { core, textmate }: TextMateCore,
  grammar: Grammar,
  theme: string,
  lines: string[],
  initial: StateStack
): { tokens: ThemeTokens[]; stack: StateStack } {
  const { colorMap, theme: resolved } = core.setTheme(theme)
  const defaultColor = resolved.fg.toUpperCase()
  const { getForeground, getFontStyle } = textmate.EncodedTokenMetadata
  const tokens: ThemeTokens[] = []
  let stack = initial
  for (const line of lines) {
    const result = tokenizeLineWithinLimits(
      line,
      (text, timeLimitMs) => grammar.tokenizeLine2(text, stack, timeLimitMs),
      warmGrammars.has(grammar) ? undefined : COLD_GRAMMAR_LINE_ATTEMPTS
    )
    if (!result) {
      break
    }
    warmGrammars.add(grammar)
    const lineTokens: ThemeTokens = { starts: [], colors: [], styles: [] }
    for (let index = 0; index < result.tokens.length; index += 2) {
      const metadata = result.tokens[index + 1]
      const color = colorMap[getForeground(metadata)]
      lineTokens.starts.push(result.tokens[index])
      lineTokens.colors.push(color?.toUpperCase() === defaultColor ? undefined : color)
      lineTokens.styles.push(Math.max(0, getFontStyle(metadata)))
    }
    tokens.push(lineTokens)
    stack = result.ruleStack
  }
  return { tokens, stack }
}

/** Splits the line wherever either theme starts a token, so each piece carries both themes. */
function mergeThemeTokens(
  line: string,
  offset: number,
  light: ThemeTokens,
  dark: ThemeTokens
): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  let lightIndex = 0
  let darkIndex = 0
  let start = 0
  while (start < line.length) {
    while (lightIndex + 1 < light.starts.length && light.starts[lightIndex + 1] <= start) {
      lightIndex += 1
    }
    while (darkIndex + 1 < dark.starts.length && dark.starts[darkIndex + 1] <= start) {
      darkIndex += 1
    }
    const end = Math.min(
      light.starts[lightIndex + 1] ?? line.length,
      dark.starts[darkIndex + 1] ?? line.length,
      line.length
    )
    tokens.push({
      content: line.slice(start, end),
      offset: offset + start,
      light: light.colors[lightIndex],
      dark: dark.colors[darkIndex],
      lightFontStyle: light.styles[lightIndex] ?? 0,
      darkFontStyle: dark.styles[darkIndex] ?? 0
    })
    start = end
  }
  return tokens
}

function createSyntaxHighlighter(
  highlighter: TextMateCore,
  grammarName: string
): SyntaxHighlighter {
  return (code, state) => {
    if (state && !state.stacks) {
      return plainResult(code, 'degraded')
    }
    try {
      const grammar = highlighter.core.getLanguage(grammarName)
      // Loading embedded languages rebuilds parent grammars, invalidating their old states.
      if (state && state.grammar !== grammar) {
        return plainResult(code, 'degraded')
      }
      const lines = splitLines(code)
      const text = lines.map(({ line }) => line)
      const { INITIAL } = highlighter.textmate
      const light = tokenizeWithTheme(
        highlighter,
        grammar,
        THEMES.light,
        text,
        state?.stacks?.light ?? INITIAL
      )
      // A line Light+ gave up on stays plain, so Dark+ need not try it.
      const dark = tokenizeWithTheme(
        highlighter,
        grammar,
        THEMES.dark,
        text.slice(0, light.tokens.length),
        state?.stacks?.dark ?? INITIAL
      )
      const complete = Math.min(light.tokens.length, dark.tokens.length)
      const tokens = lines.map(({ line, offset }, index) =>
        index < complete
          ? mergeThemeTokens(line, offset, light.tokens[index], dark.tokens[index])
          : plainLine(line, offset)
      )
      return complete < lines.length
        ? { lines: tokens, state: DEGRADED, outcome: 'degraded' }
        : {
            lines: tokens,
            state: new ResumeState(grammar, { light: light.stack, dark: dark.stack }),
            outcome: 'ok'
          }
    } catch {
      return plainResult(code, 'failed')
    }
  }
}

async function loadLanguage(key: string, attempts: number): Promise<SyntaxLanguageStatus> {
  try {
    const custom = customHighlightLanguage(key)
    if (custom) {
      const [highlighter, grammars] = await Promise.all([loadHighlighter(), custom.load()])
      await highlighter.core.loadLanguage(...grammars)
      readyLanguages.set(key, createSyntaxHighlighter(highlighter, custom.id))
    } else {
      const { bundledLanguagesInfo } = await import('shiki/langs')
      const info = bundledLanguagesInfo.find(
        (language) => language.id === key || language.aliases?.includes(key)
      )
      if (!info) {
        pendingLanguages.set(key, { status: 'unsupported' })
        return 'unsupported'
      }
      const [highlighter, { default: grammars }] = await Promise.all([
        loadHighlighter(),
        info.import()
      ])
      await highlighter.core.loadLanguage(...withVueTemplateInjections(grammars))
      readyLanguages.set(key, createSyntaxHighlighter(highlighter, info.id))
    }
    pendingLanguages.delete(key)
    return 'ready'
  } catch (error) {
    pendingLanguages.set(key, {
      status: 'failed',
      attempts: attempts + 1,
      retryAt: performance.now() + LOAD_RETRY_DELAY_MS
    })
    if (!loadFailureLogged) {
      loadFailureLogged = true
      console.warn('[syntax-highlight] failed to load a grammar; code stays plain', error)
    }
    return 'failed'
  }
}

function languageKey(language: string): string {
  return resolveHighlightLanguageKey(language)
}

/** Load a language for synchronous loadedSyntaxHighlighter access; later calls retry failures up to the cap. */
export function loadSyntaxLanguage(language: string): Promise<SyntaxLanguageStatus> {
  const key = languageKey(language)
  if (readyLanguages.has(key)) {
    return Promise.resolve('ready')
  }
  const pending = pendingLanguages.get(key)
  if (pending?.status === 'loading') {
    return pending.promise
  }
  if (pending?.status === 'unsupported') {
    return Promise.resolve('unsupported')
  }
  const attempts = pending?.attempts ?? 0
  if (
    pending?.status === 'failed' &&
    (attempts >= MAX_LOAD_ATTEMPTS || performance.now() < pending.retryAt)
  ) {
    return Promise.resolve('failed')
  }
  const promise = loadLanguage(key, attempts)
  pendingLanguages.set(key, { status: 'loading', promise, attempts })
  return promise
}

/** The highlighter for a language that has loaded, so a block can color in the same render. */
export function loadedSyntaxHighlighter(language: string): SyntaxHighlighter | null {
  return readyLanguages.get(languageKey(language)) ?? null
}
