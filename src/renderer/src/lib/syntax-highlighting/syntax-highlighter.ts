import type {
  LiveTokenizer,
  Theme,
  codeToTokens as CodeToTokensFn,
  isSupportedLanguage as IsSupportedLanguageFn
} from '@pierre/highlights/core'
import { INITIAL, type StateStack } from 'shiki/textmate'
import { BoundedMap } from '#shared/collections/bounded-map'
import { ensurePierreHighlightsLoaded } from './pierre-highlights-loader'
import {
  getLoadedPluginCodeBlockGrammar,
  loadPluginCodeBlockSyntax,
  subscribePluginCodeBlockSyntaxChanges,
  tokenizePluginCodeBlockLines,
  type LoadedPluginCodeBlockGrammar
} from './plugin-code-block-syntax'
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
export type SyntaxHighlightState = {
  readonly isDisposed: boolean
  dispose: () => void
}

export type SyntaxHighlightResult = {
  lines: SyntaxToken[][]
  state: SyntaxHighlightState
  outcome: SyntaxHighlightOutcome
}

/** Continue code after state’s previous text, producing token styles for the active scheme. */
export type SyntaxHighlighter = (
  code: string,
  theme: SyntaxColorScheme,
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
    readonly theme: SyntaxColorScheme | null,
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

class TextMateResumeState implements SyntaxHighlightState {
  private disposed = false

  constructor(
    readonly revision: string,
    readonly ruleStack: StateStack | null
  ) {}

  get isDisposed(): boolean {
    return this.disposed
  }

  dispose(): void {
    this.disposed = true
  }
}

const DEGRADED = new ResumeState(null, null, null, 0)

type PendingLanguage =
  | { status: 'loading'; promise: Promise<SyntaxLanguageStatus>; attempts: number }
  | { status: 'unsupported' }
  | { status: 'failed'; attempts: number; retryAt: number }

const readyLanguages = new Map<string, SyntaxHighlighter>()
const pluginReadyLanguages = new Set<string>()
const pendingLanguages = new BoundedMap<string, PendingLanguage>({
  maxEntries: MAX_PENDING_LANGUAGES
})
const languageChangeListeners = new Set<() => void>()
let pluginChangesSubscribed = false
let runtimePromise: Promise<HighlightsRuntime> | undefined
let loadFailureLogged = false

function ensurePluginChangesSubscribed(): void {
  if (pluginChangesSubscribed) {
    return
  }
  pluginChangesSubscribed = true
  subscribePluginCodeBlockSyntaxChanges((reason) => {
    if (reason !== 'catalog') {
      return
    }
    for (const key of pluginReadyLanguages) {
      readyLanguages.delete(key)
    }
    pluginReadyLanguages.clear()
    // Re-check previously unsupported or failed fence tags when plugins install, update, or disable.
    pendingLanguages.clear()
    for (const listener of Array.from(languageChangeListeners)) {
      try {
        listener()
      } catch (error) {
        console.error('[syntax-highlight] language change listener failed', error)
      }
    }
  })
}

/** Subscribe to plugin syntax changes that invalidate cached or unsupported fence languages. */
export function subscribeSyntaxLanguageChanges(listener: () => void): () => void {
  ensurePluginChangesSubscribed()
  languageChangeListeners.add(listener)
  return () => {
    languageChangeListeners.delete(listener)
  }
}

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
    const pierreState = state instanceof ResumeState ? state : undefined
    if (state && (!pierreState || !pierreState.tokenizer)) {
      return plainResult(code, 'degraded')
    }
    const defaultFg = runtime.defaultFg[theme]
    // Avoid allocating a throwaway LiveTokenizer WASM instance for stateless single-pass tokenization.
    if (options?.stateless && !pierreState) {
      try {
        const sanitizedCode = code.replace(/\r(?!\n)/g, ' ')
        const { tokens: rawLines } = runtime.codeToTokens(sanitizedCode, {
          lang,
          theme: runtime.themes[theme],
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
      if (
        pierreState &&
        (pierreState.lang !== lang || pierreState.theme !== theme || pierreState.isDisposed)
      ) {
        return plainResult(code, 'degraded')
      }
      const tokenizer =
        pierreState?.tokenizer ??
        (createdTokenizer = new runtime.LiveTokenizer({
          lang,
          theme: runtime.themes[theme],
          code: '',
          tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
        }))
      trackLiveTokenizer(tokenizer)
      const committedLines = pierreState?.committedLines ?? 0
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

function createPluginSyntaxHighlighter(
  runtime: HighlightsRuntime,
  loaded: LoadedPluginCodeBlockGrammar
): SyntaxHighlighter {
  return (code, theme, state, options) => {
    const tmState = state instanceof TextMateResumeState ? state : undefined
    if (
      state &&
      (!tmState || !tmState.ruleStack || tmState.revision !== loaded.revision || tmState.isDisposed)
    ) {
      return plainResult(code, 'degraded')
    }
    try {
      const initialState =
        options?.stateless && !tmState ? INITIAL : (tmState?.ruleStack ?? INITIAL)
      const {
        lines,
        state: nextRuleStack,
        degraded
      } = tokenizePluginCodeBlockLines(
        loaded.grammar,
        code,
        runtime.themes[theme],
        runtime.defaultFg[theme],
        initialState
      )
      return {
        lines,
        state: degraded ? DEGRADED : new TextMateResumeState(loaded.revision, nextRuleStack),
        outcome: degraded ? 'degraded' : 'ok'
      }
    } catch {
      return plainResult(code, 'failed')
    }
  }
}

async function loadLanguage(key: string, attempts: number): Promise<SyntaxLanguageStatus> {
  ensurePluginChangesSubscribed()
  if (PLAIN_LANGUAGES.has(key)) {
    pendingLanguages.set(key, { status: 'unsupported' })
    return 'unsupported'
  }
  try {
    const runtime = await loadRuntime()
    if (!runtime.isSupportedLanguage(key)) {
      const pluginStatus = await loadPluginCodeBlockSyntax(key)
      if (pluginStatus === 'ready') {
        const loaded = getLoadedPluginCodeBlockGrammar(key)
        if (loaded) {
          readyLanguages.set(key, createPluginSyntaxHighlighter(runtime, loaded))
          pluginReadyLanguages.add(key)
          pendingLanguages.delete(key)
          return 'ready'
        }
      }
      if (pluginStatus === 'failed') {
        pendingLanguages.set(key, {
          status: 'failed',
          attempts: attempts + 1,
          retryAt: performance.now() + LOAD_RETRY_DELAY_MS
        })
        return 'failed'
      }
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
