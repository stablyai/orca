import type {
  LiveTokenizer,
  Theme,
  isSupportedLanguage as IsSupportedLanguageFn
} from '@pierre/highlights/core'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { arkTsLexerInput, isArkTs } from './arkts'
import { ensurePierreHighlightsLoaded } from './pierre-highlights-loader'
import type { SyntaxColorScheme } from './syntax-color-scheme'

export type SyntaxToken = {
  content: string
  offset: number
  /** Undefined where the theme uses its default text color, so the surface's own color shows. */
  color: string | undefined
  /** `SYNTAX_FONT_STYLE` bits. */
  fontStyle: number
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

/** Continue code after state’s previous text, producing token styles for the active scheme. */
export type SyntaxHighlighter = (
  code: string,
  theme: SyntaxColorScheme,
  state?: SyntaxHighlightState
) => SyntaxHighlightResult

/** `unsupported`: no grammar for the language. `failed`: the grammar could not load. */
export type SyntaxLanguageStatus = 'ready' | 'unsupported' | 'failed'

const MAX_LOAD_ATTEMPTS = 3
const LOAD_RETRY_DELAY_MS = 2000
// Arbitrary fence labels must not grow the table without limit.
const MAX_PENDING_LANGUAGES = 256
const PLAIN_LANGUAGES = new Set(['', 'plain', 'plaintext', 'text', 'txt'])

type HighlightsRuntime = {
  LiveTokenizer: typeof LiveTokenizer
  isSupportedLanguage: typeof IsSupportedLanguageFn
  themes: Record<SyntaxColorScheme, Theme>
  defaultFg: Record<SyntaxColorScheme, string | undefined>
}

class ResumeState {
  /** `tokenizer` is null once the document degraded; it never resumes coloring after that. */
  constructor(
    readonly lang: string | null,
    readonly theme: SyntaxColorScheme | null,
    readonly tokenizer: LiveTokenizer | null,
    readonly committedLines: number
  ) {}
}

const DEGRADED = new ResumeState(null, null, null, 0)

type PendingLanguage =
  | { status: 'loading'; promise: Promise<SyntaxLanguageStatus>; attempts: number }
  | { status: 'unsupported' }
  | { status: 'failed'; attempts: number; retryAt: number }

const readyLanguages = new Map<string, SyntaxHighlighter>()
const pendingLanguages = new BoundedMap<string, PendingLanguage>({
  maxEntries: MAX_PENDING_LANGUAGES
})
let runtimePromise: Promise<HighlightsRuntime> | undefined
let loadFailureLogged = false

function loadRuntime(): Promise<HighlightsRuntime> {
  runtimePromise ??= Promise.all([
    import('@pierre/highlights/core'),
    ensurePierreHighlightsLoaded(),
    import('@pierre/highlights/themes/light-plus'),
    import('@pierre/highlights/themes/dark-plus')
  ])
    .then(([highlights, , lightModule, darkModule]) => {
      const light = lightModule.default
      const dark = darkModule.default
      return {
        LiveTokenizer: highlights.LiveTokenizer,
        isSupportedLanguage: highlights.isSupportedLanguage,
        themes: { light, dark },
        defaultFg: {
          light: highlights.codeToTokens('', { lang: 'text', theme: light }).fg?.toUpperCase(),
          dark: highlights.codeToTokens('', { lang: 'text', theme: dark }).fg?.toUpperCase()
        }
      }
    })
    .catch((error: unknown) => {
      runtimePromise = undefined
      throw error
    })
  return runtimePromise
}

function plainLine(line: string, offset: number): SyntaxToken[] {
  return line ? [{ content: line, offset, color: undefined, fontStyle: 0 }] : []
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

function createSyntaxHighlighter(runtime: HighlightsRuntime, lang: string): SyntaxHighlighter {
  return (code, theme, state) => {
    if (state && !state.tokenizer) {
      return plainResult(code, 'degraded')
    }
    try {
      if (state && (state.lang !== lang || state.theme !== theme)) {
        return plainResult(code, 'degraded')
      }
      const tokenizer =
        state?.tokenizer ??
        new runtime.LiveTokenizer({
          lang: isArkTs(lang) ? 'typescript' : lang,
          theme: runtime.themes[theme],
          code: ''
        })
      const committedLines = state?.committedLines ?? 0
      const lastLine = tokenizer.lineCount - 1
      const lastCol = tokenizer.getLineLength(lastLine)
      const start =
        committedLines === 0
          ? { line: 0, character: 0 }
          : { line: committedLines - 1, character: tokenizer.getLineLength(committedLines - 1) }
      // LiveTokenizer treats lone \r as a line break while splitLines splits on \r?\n; preserve 1:1 offsets.
      const sanitizedCode = (isArkTs(lang) ? arkTsLexerInput(code) : code).replace(/\r(?!\n)/g, ' ')
      const newText = committedLines === 0 ? sanitizedCode : `\n${sanitizedCode}`
      tokenizer.applyEdits([
        { range: { start, end: { line: lastLine, character: lastCol } }, newText }
      ])

      const defaultFg = runtime.defaultFg[theme]
      const lines = splitLines(code)
      const tokenLines: SyntaxToken[][] = lines.map(({ line, offset }, index) => {
        if (!line) {
          return []
        }
        const { tokens } = tokenizer.getLineTokens(committedLines + index)
        if (tokens.length === 0) {
          return plainLine(line, offset)
        }
        return tokens.map((token) => ({
          content: line.slice(token.offset, token.offset + token.content.length),
          offset: offset + token.offset,
          color: token.color?.toUpperCase() === defaultFg ? undefined : token.color,
          fontStyle: token.fontStyle ?? 0
        }))
      })

      return {
        lines: tokenLines,
        state: new ResumeState(lang, theme, tokenizer, committedLines + lines.length),
        outcome: 'ok'
      }
    } catch {
      return plainResult(code, 'failed')
    }
  }
}

async function loadLanguage(key: string, attempts: number): Promise<SyntaxLanguageStatus> {
  if (PLAIN_LANGUAGES.has(key)) {
    pendingLanguages.set(key, { status: 'unsupported' })
    return 'unsupported'
  }
  try {
    const runtime = await loadRuntime()
    if (!isArkTs(key) && !runtime.isSupportedLanguage(key)) {
      pendingLanguages.set(key, { status: 'unsupported' })
      return 'unsupported'
    }
    readyLanguages.set(key, createSyntaxHighlighter(runtime, key))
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
  return language.trim().toLowerCase()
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
