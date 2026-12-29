import type {
  LiveTokenizer,
  Theme,
  codeToTokens as CodeToTokensFn,
  isSupportedLanguage as IsSupportedLanguageFn
} from '@pierre/highlights/core'
import type { PluginMonacoTheme } from '../editor/appearance/plugin-monaco-theme'
import { editorSyntaxTheme } from '../editor/appearance/editor-syntax-theme'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { ensurePierreHighlightsLoaded } from './pierre-highlights-loader'
import type { SyntaxColorScheme } from './syntax-color-scheme'

export type SyntaxTheme = SyntaxColorScheme | PluginMonacoTheme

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
  theme: SyntaxTheme,
  state?: SyntaxHighlightState,
  options?: { stateless?: boolean }
) => SyntaxHighlightResult

/** `unsupported`: no grammar for the language. `failed`: the grammar could not load. */
export type SyntaxLanguageStatus = 'ready' | 'unsupported' | 'failed'

const MAX_LOAD_ATTEMPTS = 3
const LOAD_RETRY_DELAY_MS = 2000
// Arbitrary fence labels must not grow the table without limit.
const MAX_PENDING_LANGUAGES = 256
const MAX_TOKENIZED_LINE_LENGTH = 20_000
// Cap concurrent LiveTokenizer WASM instances (each owns linear memory until disposed).
const MAX_ACTIVE_LIVE_TOKENIZERS = 16
// Why: ansi tokens drop escape bytes in codeToTokens, so spans cannot be sliced 1:1 from source.
const PLAIN_LANGUAGES = new Set(['', 'ansi', 'plain', 'plaintext', 'text', 'txt'])

type HighlightsRuntime = {
  LiveTokenizer: typeof LiveTokenizer
  codeToTokens: typeof CodeToTokensFn
  isSupportedLanguage: typeof IsSupportedLanguageFn
  themes: Record<SyntaxColorScheme, Theme>
  defaultFg: Record<SyntaxColorScheme, string | undefined>
}

const activeTokenizers = new Set<LiveTokenizer>()

function trackLiveTokenizer(tokenizer: LiveTokenizer): void {
  activeTokenizers.delete(tokenizer)
  activeTokenizers.add(tokenizer)
  while (activeTokenizers.size > MAX_ACTIVE_LIVE_TOKENIZERS) {
    const oldest = activeTokenizers.values().next().value
    if (!oldest) {
      break
    }
    activeTokenizers.delete(oldest)
    try {
      oldest.dispose()
    } catch {}
  }
}

function disposeLiveTokenizer(tokenizer: LiveTokenizer | null): void {
  if (!tokenizer) {
    return
  }
  activeTokenizers.delete(tokenizer)
  try {
    tokenizer.dispose()
  } catch {}
}

class ResumeState {
  /** `tokenizer` is null once the document degraded; it never resumes coloring after that. */
  constructor(
    readonly lang: string | null,
    readonly theme: SyntaxTheme | null,
    readonly tokenizer: LiveTokenizer | null,
    readonly committedLines: number
  ) {}

  get isDisposed(): boolean {
    return this.tokenizer !== null && !activeTokenizers.has(this.tokenizer)
  }

  dispose(): void {
    disposeLiveTokenizer(this.tokenizer)
  }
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
        codeToTokens: highlights.codeToTokens,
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
  return (code, theme, state, options) => {
    if (state && !state.tokenizer) {
      return plainResult(code, 'degraded')
    }
    const palette =
      typeof theme === 'string' ? runtime.themes[theme] : editorSyntaxTheme(theme, runtime.themes)
    const defaultFg =
      typeof theme === 'string'
        ? runtime.defaultFg[theme]
        : palette.style['editor.foreground']?.toUpperCase()
    // Avoid allocating a throwaway LiveTokenizer WASM instance for stateless single-pass tokenization.
    if (options?.stateless && !state) {
      try {
        const sanitizedCode = code.replace(/\r(?!\n)/g, ' ')
        const { tokens: rawLines } = runtime.codeToTokens(sanitizedCode, {
          lang,
          theme: palette,
          tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
        })
        const lines = splitLines(code)
        const tokenLines: SyntaxToken[][] = lines.map(({ line, offset }, index) => {
          if (!line) {
            return []
          }
          const lineTokens = rawLines[index]
          if (!lineTokens || lineTokens.length === 0) {
            return plainLine(line, offset)
          }
          return lineTokens.map((token) => ({
            content: line.slice(token.offset, token.offset + token.content.length),
            offset: offset + token.offset,
            color: token.color?.toUpperCase() === defaultFg ? undefined : token.color,
            fontStyle: token.fontStyle ?? 0
          }))
        })
        return { lines: tokenLines, state: DEGRADED, outcome: 'ok' }
      } catch {
        return plainResult(code, 'failed')
      }
    }
    let createdTokenizer: LiveTokenizer | null = null
    try {
      if (state && (state.lang !== lang || state.theme !== theme || state.isDisposed)) {
        return plainResult(code, 'degraded')
      }
      const tokenizer =
        state?.tokenizer ??
        (createdTokenizer = new runtime.LiveTokenizer({
          lang,
          theme: palette,
          code: '',
          tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
        }))
      trackLiveTokenizer(tokenizer)
      const committedLines = state?.committedLines ?? 0
      const lastLine = tokenizer.lineCount - 1
      const lastCol = tokenizer.getLineLength(lastLine)
      const start =
        committedLines === 0
          ? { line: 0, character: 0 }
          : { line: committedLines - 1, character: tokenizer.getLineLength(committedLines - 1) }
      // LiveTokenizer treats lone \r as a line break while splitLines splits on \r?\n; preserve 1:1 offsets.
      const sanitizedCode = code.replace(/\r(?!\n)/g, ' ')
      const newText = committedLines === 0 ? sanitizedCode : `\n${sanitizedCode}`
      tokenizer.applyEdits([
        { range: { start, end: { line: lastLine, character: lastCol } }, newText }
      ])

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
      disposeLiveTokenizer(createdTokenizer)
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
    if (!runtime.isSupportedLanguage(key)) {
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
  const key = language.trim().toLowerCase()
  return key === 'ets' || key === 'arkts' ? 'typescript' : key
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
