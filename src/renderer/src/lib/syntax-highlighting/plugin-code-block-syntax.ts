import type { Theme, ThemeSyntaxSettings } from '@pierre/highlights/core'
import { INITIAL, type IGrammar, type StateStack } from 'shiki/textmate'
import {
  parsePluginSyntaxPayload,
  type PluginSyntaxMetadata
} from '#shared/plugins/artifacts/plugin-syntax-artifact'
import {
  ensurePluginSyntaxesLoaded,
  matchPluginSyntaxByLanguage,
  usePluginSyntaxStore
} from '@/store/plugins/syntax/plugin-syntax-packs'
import { loadOniguruma } from './oniguruma'
import { compilePluginGrammar, onigLibrary, tokenizeLineWithinLimits } from './textmate-core'

const FONT_STYLE_ITALIC = 1
const FONT_STYLE_BOLD = 2
const MAX_COMPILED_GRAMMARS = 16

export type PluginCodeBlockToken = {
  content: string
  offset: number
  color: string | undefined
  fontStyle: number
}

export type PluginCodeBlockDualToken = {
  content: string
  htmlStyle: Record<string, string> | undefined
}

export type LoadedPluginCodeBlockGrammar = {
  readonly id: string
  readonly revision: string
  readonly grammar: IGrammar
}

type CompiledGrammarEntry = LoadedPluginCodeBlockGrammar & {
  dispose: () => void
}

// Ordered most-specific first; maps TextMate scopes onto @pierre/highlights theme syntax keys.
const TEXTMATE_SCOPE_TO_PIERRE_STYLE: readonly (readonly [string, string])[] = [
  ['comment.block.documentation', 'comment.doc'],
  ['comment.line.documentation', 'comment.doc'],
  ['comment', 'comment'],
  ['string.regexp', 'string.regex'],
  ['string', 'string'],
  ['constant.character.escape', 'string.escape'],
  ['constant.numeric', 'number'],
  ['constant.language.boolean', 'boolean'],
  ['constant.language', 'constant.builtin'],
  ['constant', 'constant'],
  ['support.constant', 'constant'],
  ['keyword.control.import', 'keyword.import'],
  ['keyword.control.from', 'keyword.import'],
  ['keyword.control.export', 'keyword.import'],
  ['keyword.control', 'keyword.control'],
  ['keyword.operator', 'operator'],
  ['keyword', 'keyword'],
  ['storage', 'keyword'],
  ['variable.language', 'variable.special'],
  ['variable.parameter', 'variable.parameter'],
  ['variable.other.property', 'property'],
  ['variable.other.object.property', 'property'],
  ['variable.other.member', 'property'],
  ['support.type.property-name', 'property'],
  ['variable', 'variable'],
  ['support.variable', 'variable'],
  ['entity.name.function', 'function'],
  ['support.function', 'function'],
  ['entity.name.type.enum', 'enum'],
  ['entity.name.namespace', 'namespace'],
  ['entity.name.type', 'type'],
  ['entity.name.class', 'type'],
  ['entity.other.inherited-class', 'type'],
  ['support.type.primitive', 'type.builtin'],
  ['support.type.builtin', 'type.builtin'],
  ['support.type', 'type'],
  ['support.class', 'type'],
  ['entity.name.tag', 'tag'],
  ['entity.other.attribute-name', 'attribute'],
  ['entity.name.decorator', 'attribute'],
  ['meta.decorator', 'attribute'],
  ['markup.heading', 'title'],
  ['markup.bold', 'emphasis.strong'],
  ['markup.italic', 'emphasis'],
  ['markup.raw', 'text.literal'],
  ['markup.inline.raw', 'text.literal'],
  ['markup.underline.link', 'link_text']
]

const SPECIAL_PUNCTUATION_PREFIXES: readonly string[] = [
  'punctuation.section.embedded',
  'punctuation.definition.template-expression'
]

const compiledGrammars = new Map<string, CompiledGrammarEntry>()
const inflightLoads = new Map<string, Promise<'ready' | 'failed'>>()
const changeListeners = new Set<(reason: 'catalog' | 'compiled') => void>()
let storeSubscribed = false

function grammarCacheKey(entry: Pick<PluginSyntaxMetadata, 'id' | 'revision'>): string {
  return `${entry.id}@${entry.revision}`
}

function notifyChangeListeners(reason: 'catalog' | 'compiled'): void {
  for (const listener of Array.from(changeListeners)) {
    try {
      listener(reason)
    } catch (error) {
      console.error('[plugin-syntax] code-block change listener failed', error)
    }
  }
}

function ensureStoreSubscription(): void {
  if (storeSubscribed) {
    return
  }
  storeSubscribed = true
  let previousSignature = entriesSignature(usePluginSyntaxStore.getState().entries)
  usePluginSyntaxStore.subscribe((state) => {
    if (!state.loaded) {
      return
    }
    const nextSignature = entriesSignature(state.entries)
    if (nextSignature === previousSignature) {
      return
    }
    previousSignature = nextSignature
    const activeKeys = new Set(state.entries.map(grammarCacheKey))
    for (const [key, entry] of compiledGrammars) {
      if (!activeKeys.has(key)) {
        compiledGrammars.delete(key)
        try {
          entry.dispose()
        } catch {}
      }
    }
    notifyChangeListeners('catalog')
  })
}

function entriesSignature(entries: readonly PluginSyntaxMetadata[]): string {
  return entries
    .map((entry) => `${entry.id}@${entry.revision}:${entry.extensions.join(',')}:${entry.label}`)
    .join('\n')
}

function cacheCompiledGrammar(key: string, entry: CompiledGrammarEntry): void {
  compiledGrammars.delete(key)
  compiledGrammars.set(key, entry)
  while (compiledGrammars.size > MAX_COMPILED_GRAMMARS) {
    const oldest = compiledGrammars.entries().next().value
    if (!oldest) {
      break
    }
    compiledGrammars.delete(oldest[0])
    try {
      oldest[1].dispose()
    } catch {}
  }
}

/** Subscribe to plugin syntax catalog updates (`catalog`) or newly compiled grammars (`compiled`). */
export function subscribePluginCodeBlockSyntaxChanges(
  listener: (reason: 'catalog' | 'compiled') => void
): () => void {
  ensureStoreSubscription()
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

/** Returns the installed plugin syntax matching a fence language tag, if already known. */
export function resolvePluginCodeBlockLanguage(language: string): PluginSyntaxMetadata | null {
  ensureStoreSubscription()
  return matchPluginSyntaxByLanguage(usePluginSyntaxStore.getState().entries, language)
}

/** Returns a compiled plugin grammar for `language` if loaded, without blocking. */
export function getLoadedPluginCodeBlockGrammar(
  language: string
): LoadedPluginCodeBlockGrammar | null {
  ensureStoreSubscription()
  const entry = matchPluginSyntaxByLanguage(usePluginSyntaxStore.getState().entries, language)
  if (!entry) {
    return null
  }
  const key = grammarCacheKey(entry)
  const compiled = compiledGrammars.get(key)
  if (!compiled) {
    return null
  }
  // Refresh LRU recency.
  compiledGrammars.delete(key)
  compiledGrammars.set(key, compiled)
  return compiled
}

/** Loads and compiles a matching installed syntax plugin for a fenced code block language. */
export async function loadPluginCodeBlockSyntax(
  language: string
): Promise<'ready' | 'unsupported' | 'failed'> {
  ensureStoreSubscription()
  ensurePluginSyntaxesLoaded()
  const state = usePluginSyntaxStore.getState()
  const entries = state.loaded ? state.entries : await state.fetchEntries()
  const entry = matchPluginSyntaxByLanguage(entries, language)
  if (!entry) {
    return 'unsupported'
  }
  const key = grammarCacheKey(entry)
  if (compiledGrammars.has(key)) {
    return 'ready'
  }
  const existing = inflightLoads.get(key)
  if (existing) {
    return existing
  }
  const loadSyntax = window.api?.plugins?.loadSyntax
  if (!loadSyntax) {
    return 'unsupported'
  }
  const promise = Promise.all([loadSyntax(entry.id), loadOniguruma()])
    .then(([rawPayload, oniguruma]): 'ready' | 'failed' => {
      const payload = parsePluginSyntaxPayload(rawPayload)
      if (!payload) {
        return 'failed'
      }
      const compiled = compilePluginGrammar(
        payload.scopeName,
        payload.grammars,
        onigLibrary(oniguruma)
      )
      if (!compiled) {
        return 'failed'
      }
      cacheCompiledGrammar(key, {
        id: entry.id,
        revision: entry.revision,
        grammar: compiled.grammar,
        dispose: compiled.dispose
      })
      notifyChangeListeners('compiled')
      return 'ready'
    })
    .catch((): 'failed' => 'failed')
    .finally(() => {
      inflightLoads.delete(key)
    })
  inflightLoads.set(key, promise)
  return promise
}

function matchScopeToPierreKey(scope: string): string | null {
  for (const [prefix, styleKey] of TEXTMATE_SCOPE_TO_PIERRE_STYLE) {
    if (scope === prefix || scope.startsWith(`${prefix}.`)) {
      return styleKey
    }
  }
  return null
}

function resolvePierreStyleKey(scopes: readonly string[]): string | null {
  let punctuation = false
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index] ?? ''
    if (
      SPECIAL_PUNCTUATION_PREFIXES.some(
        (prefix) => scope === prefix || scope.startsWith(`${prefix}.`)
      )
    ) {
      return 'punctuation.special'
    }
    if (
      scope === 'meta.embedded' ||
      scope.startsWith('meta.embedded.') ||
      scope === 'meta.interpolation' ||
      scope.startsWith('meta.interpolation.')
    ) {
      break
    }
    if (scope.startsWith('punctuation.')) {
      punctuation = true
      continue
    }
    const matched = matchScopeToPierreKey(scope)
    if (matched) {
      return matched
    }
  }
  return punctuation ? 'punctuation' : null
}

function lookupThemeSyntax(theme: Theme, styleKey: string | null): ThemeSyntaxSettings | null {
  const syntax = theme.style.syntax
  if (!styleKey || !syntax) {
    return null
  }
  let candidate: string | null = styleKey
  while (candidate) {
    const raw = syntax[candidate]
    if (typeof raw === 'string') {
      return { color: raw }
    }
    if (raw) {
      return raw
    }
    const dot = candidate.lastIndexOf('.')
    candidate = dot === -1 ? null : candidate.slice(0, dot)
  }
  return null
}

function normalizeOpaqueHex(color: string | undefined): string | undefined {
  if (!color) {
    return undefined
  }
  const upper = color.toUpperCase()
  return upper.length === 9 && upper.endsWith('FF') ? upper.slice(0, 7) : upper
}

function themeDefaultFg(theme: Theme): string | undefined {
  return normalizeOpaqueHex(
    theme.style['editor.foreground'] ?? theme.style.text ?? theme.style.foreground
  )
}

function settingsFontStyle(settings: ThemeSyntaxSettings | null): number {
  if (!settings) {
    return 0
  }
  let bits = 0
  if (settings.font_style === 'italic') {
    bits |= FONT_STYLE_ITALIC
  }
  if (typeof settings.font_weight === 'number' && settings.font_weight >= 600) {
    bits |= FONT_STYLE_BOLD
  }
  return bits
}

/** Tokenize lines with a plugin TextMate grammar under bounded per-line limits for one color scheme. */
export function tokenizePluginCodeBlockLines(
  grammar: IGrammar,
  code: string,
  theme: Theme,
  defaultFg: string | undefined,
  initialState: StateStack = INITIAL
): { lines: PluginCodeBlockToken[][]; state: StateStack; degraded: boolean } {
  const normalizedDefaultFg = normalizeOpaqueHex(defaultFg ?? themeDefaultFg(theme))
  const rawLines = code.split(/\r?\n/)
  const lines: PluginCodeBlockToken[][] = []
  let ruleStack = initialState
  let degraded = false
  let offset = 0

  for (const line of rawLines) {
    const lineStart = offset
    offset = code.indexOf('\n', lineStart + line.length) + 1
    if (!line) {
      lines.push([])
      continue
    }
    if (degraded) {
      lines.push([{ content: line, offset: lineStart, color: undefined, fontStyle: 0 }])
      continue
    }
    const result = tokenizeLineWithinLimits(line, (input, timeLimitMs) =>
      grammar.tokenizeLine(input, ruleStack, timeLimitMs)
    )
    if (!result) {
      degraded = true
      lines.push([{ content: line, offset: lineStart, color: undefined, fontStyle: 0 }])
      continue
    }
    ruleStack = result.ruleStack
    const tokens: PluginCodeBlockToken[] = []
    let cursor = 0
    for (const token of result.tokens) {
      const start = Math.max(token.startIndex, cursor)
      const end = Math.min(token.endIndex, line.length)
      if (end <= start) {
        continue
      }
      if (start > cursor) {
        tokens.push({
          content: line.slice(cursor, start),
          offset: lineStart + cursor,
          color: undefined,
          fontStyle: 0
        })
      }
      cursor = end
      const settings = lookupThemeSyntax(theme, resolvePierreStyleKey(token.scopes))
      const color =
        normalizeOpaqueHex(settings?.color) === normalizedDefaultFg ? undefined : settings?.color
      const fontStyle = settingsFontStyle(settings)
      const prev = tokens.at(-1)
      if (prev && prev.color === color && prev.fontStyle === fontStyle) {
        prev.content += line.slice(start, end)
      } else {
        tokens.push({
          content: line.slice(start, end),
          offset: lineStart + start,
          color,
          fontStyle
        })
      }
    }
    if (cursor < line.length) {
      tokens.push({
        content: line.slice(cursor),
        offset: lineStart + cursor,
        color: undefined,
        fontStyle: 0
      })
    }
    lines.push(
      tokens.length > 0
        ? tokens
        : [{ content: line, offset: lineStart, color: undefined, fontStyle: 0 }]
    )
  }

  return { lines, state: ruleStack, degraded }
}

/** Tokenize a whole code block into dual-theme style objects compatible with markdown-code-highlight. */
export function tokenizePluginCodeBlockDualTheme(
  grammar: IGrammar,
  code: string,
  themes: { readonly light: Theme; readonly dark: Theme }
): PluginCodeBlockDualToken[][] {
  const lightDefault = themeDefaultFg(themes.light)
  const darkDefault = themeDefaultFg(themes.dark)
  const styleCache = new Map<string, Record<string, string> | undefined>()

  const getHtmlStyle = (styleKey: string | null): Record<string, string> | undefined => {
    if (!styleKey) {
      return undefined
    }
    if (styleCache.has(styleKey)) {
      return styleCache.get(styleKey)
    }
    const light = lookupThemeSyntax(themes.light, styleKey)
    const dark = lookupThemeSyntax(themes.dark, styleKey)
    const lightColor = normalizeOpaqueHex(light?.color) === lightDefault ? undefined : light?.color
    const darkColor = normalizeOpaqueHex(dark?.color) === darkDefault ? undefined : dark?.color
    if (!lightColor && !darkColor) {
      styleCache.set(styleKey, undefined)
      return undefined
    }
    const htmlStyle: Record<string, string> = {}
    if (lightColor) {
      htmlStyle.color = lightColor
    }
    if (darkColor) {
      htmlStyle['--hls-dark'] = darkColor
    }
    if (light?.font_style === 'italic' || dark?.font_style === 'italic') {
      htmlStyle['font-style'] = 'italic'
    }
    if (
      (typeof light?.font_weight === 'number' && light.font_weight >= 600) ||
      (typeof dark?.font_weight === 'number' && dark.font_weight >= 600)
    ) {
      htmlStyle['font-weight'] = 'bold'
    }
    styleCache.set(styleKey, htmlStyle)
    return htmlStyle
  }

  const rawLines = code.split(/\r?\n/)
  const output: PluginCodeBlockDualToken[][] = []
  let ruleStack: StateStack = INITIAL
  let degraded = false

  for (const line of rawLines) {
    if (!line) {
      output.push([])
      continue
    }
    if (degraded) {
      output.push([{ content: line, htmlStyle: undefined }])
      continue
    }
    const result = tokenizeLineWithinLimits(line, (input, timeLimitMs) =>
      grammar.tokenizeLine(input, ruleStack, timeLimitMs)
    )
    if (!result) {
      degraded = true
      output.push([{ content: line, htmlStyle: undefined }])
      continue
    }
    ruleStack = result.ruleStack
    const tokens: PluginCodeBlockDualToken[] = []
    let cursor = 0
    for (const token of result.tokens) {
      const start = Math.max(token.startIndex, cursor)
      const end = Math.min(token.endIndex, line.length)
      if (end <= start) {
        continue
      }
      if (start > cursor) {
        tokens.push({ content: line.slice(cursor, start), htmlStyle: undefined })
      }
      cursor = end
      const htmlStyle = getHtmlStyle(resolvePierreStyleKey(token.scopes))
      const prev = tokens.at(-1)
      if (prev && prev.htmlStyle === htmlStyle) {
        prev.content += line.slice(start, end)
      } else {
        tokens.push({ content: line.slice(start, end), htmlStyle })
      }
    }
    if (cursor < line.length) {
      tokens.push({ content: line.slice(cursor), htmlStyle: undefined })
    }
    output.push(tokens.length > 0 ? tokens : [{ content: line, htmlStyle: undefined }])
  }

  return output
}
