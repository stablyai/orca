import type * as Monaco from 'monaco-editor'
import type { Lang, LiveTokenizer, Theme } from '@pierre/highlights/core'
import { unrefTimer } from '#shared/timers/unref-timer'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import { defaultPierreScopeMapper } from './pierre-scope-map'

export { defaultPierreScopeMapper }

// Match Monaco's default editor.maxTokenizationLineLength so huge minified lines stay fast.
export const MAX_TOKENIZED_LINE_LENGTH = 20_000
// Cap live WASM instances across open models; evicted sessions rehydrate lazily from their lines.
const MAX_ACTIVE_TOKENIZERS = 16
const IDLE_TOKENIZER_TTL_MS = 60_000

export const MINIMAL_THEME: Theme = { name: 'monaco', appearance: 'dark', style: {} }

type PierreRuntime = {
  LiveTokenizer: typeof LiveTokenizer
  tokenNames: readonly string[]
}

type PierreLineTokenReader = (
  tokenizer: LiveTokenizer,
  lineIndex: number,
  line: string,
  tokenNames: readonly string[]
) => Monaco.languages.IToken[]

let runtimePromise: Promise<PierreRuntime> | undefined

export function loadPierreRuntime(): Promise<PierreRuntime> {
  runtimePromise ??= Promise.all([
    import('@pierre/highlights/core'),
    ensurePierreHighlightsLoaded()
  ])
    .then(([highlights]) => ({
      LiveTokenizer: highlights.LiveTokenizer,
      tokenNames: highlights.tokenNames
    }))
    .catch((error: unknown) => {
      runtimePromise = undefined
      throw error
    })
  return runtimePromise
}

type ActiveTokenizerEntry = {
  sessionRef: WeakRef<PierreLineSession>
  tokenizer: LiveTokenizer
  lastUsedAt: number
}

let nextSessionId = 0
// Weakly reference sessions so GC can reclaim disposed models and release their WASM tokenizers via finalization, capacity sweep, or idle TTL.
const activeTokenizers = new Map<number, ActiveTokenizerEntry>()
let idleSweepTimer: ReturnType<typeof setTimeout> | undefined

function clearIdleSweepTimer(): void {
  if (idleSweepTimer !== undefined) {
    clearTimeout(idleSweepTimer)
    idleSweepTimer = undefined
  }
}

function disposeActiveTokenizer(sessionId: number): void {
  const entry = activeTokenizers.get(sessionId)
  if (!entry) {
    return
  }
  activeTokenizers.delete(sessionId)
  tokenizerFinalizer.unregister(entry)
  entry.tokenizer.dispose()
  if (activeTokenizers.size === 0) {
    clearIdleSweepTimer()
  }
}

const tokenizerFinalizer = new FinalizationRegistry<number>(disposeActiveTokenizer)

function sweepIdleTokenizers(): void {
  idleSweepTimer = undefined
  const now = Date.now()
  let nextDelayMs: number | undefined
  for (const [id, entry] of activeTokenizers) {
    const ageMs = now - entry.lastUsedAt
    if (ageMs >= IDLE_TOKENIZER_TTL_MS) {
      disposeActiveTokenizer(id)
    } else {
      nextDelayMs = Math.max(1_000, IDLE_TOKENIZER_TTL_MS - ageMs)
      break
    }
  }
  if (nextDelayMs !== undefined) {
    idleSweepTimer = setTimeout(sweepIdleTokenizers, nextDelayMs)
    unrefTimer(idleSweepTimer)
  }
}

function scheduleIdleTokenizerSweep(): void {
  if (idleSweepTimer !== undefined || activeTokenizers.size === 0) {
    return
  }
  idleSweepTimer = setTimeout(sweepIdleTokenizers, IDLE_TOKENIZER_TTL_MS)
  unrefTimer(idleSweepTimer)
}

function acquireTokenizer(runtime: PierreRuntime, session: PierreLineSession): LiveTokenizer {
  const now = Date.now()
  const existing = activeTokenizers.get(session.id)
  if (existing) {
    existing.lastUsedAt = now
    activeTokenizers.delete(session.id)
    activeTokenizers.set(session.id, existing)
    scheduleIdleTokenizerSweep()
    return existing.tokenizer
  }
  if (activeTokenizers.size >= MAX_ACTIVE_TOKENIZERS) {
    for (const [id, entry] of activeTokenizers) {
      if (entry.sessionRef.deref() === undefined) {
        disposeActiveTokenizer(id)
      }
    }
    if (activeTokenizers.size >= MAX_ACTIVE_TOKENIZERS) {
      const oldest = activeTokenizers.keys().next().value
      if (oldest !== undefined) {
        disposeActiveTokenizer(oldest)
      }
    }
  }
  const tokenizer = new runtime.LiveTokenizer({
    lang: session.lang,
    theme: MINIMAL_THEME,
    code: session.lines.map((line) => line.text).join('\n'),
    tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
  })
  const entry: ActiveTokenizerEntry = {
    sessionRef: new WeakRef(session),
    tokenizer,
    lastUsedAt: now
  }
  activeTokenizers.set(session.id, entry)
  tokenizerFinalizer.register(session, session.id, entry)
  scheduleIdleTokenizerSweep()
  return tokenizer
}

type Line = { text: string; index: number; epoch: number }
// Replaces pre-edit lines first..last with text; Monaco keeps line last's end state for the final line.
type LineReplacement = { first: number; last: number; text: string[] }

function sanitize(line: string): string {
  // Monaco has already split lines, but Pierre also treats lone CRs as breaks.
  return line.length > MAX_TOKENIZED_LINE_LENGTH ? '' : line.replaceAll('\r', ' ')
}

class PierreLineSession {
  readonly id = ++nextSessionId
  lines: Line[] = []
  readonly start: Line = { text: '', index: -1, epoch: 0 }

  constructor(
    readonly lang: Lang,
    readonly runtime: PierreRuntime
  ) {}

  // Replacements must be disjoint and top to bottom; one tokenizer update and one line rebuild per batch.
  replace(replacements: readonly LineReplacement[]): LiveTokenizer {
    const tokenizer = acquireTokenizer(this.runtime, this)
    const update = tokenizer.applyEdits(
      replacements.map(({ first, last, text }) => ({
        range: {
          start: { line: first, character: 0 },
          end: { line: last, character: this.lines[last].text.length }
        },
        newText: text.join('\n')
      }))
    )

    // Monaco retains each range's last end state and shifts the untouched lines between ranges.
    const old = this.lines
    const shifted = replacements.some(({ first, last, text }) => first !== last || text.length > 1)
    const lines = shifted ? old.slice(0, replacements[0].first) : old
    const keep = (line: Line): void => {
      line.index = lines.length
      lines.push(line)
    }
    let copied = replacements[0].first
    for (const { first, last, text } of replacements) {
      const retained = old[last]
      retained.text = text.at(-1)!
      if (shifted) {
        while (copied < first) {
          keep(old[copied++])
        }
        for (let i = 0; i < text.length - 1; i++) {
          keep({ text: text[i], index: 0, epoch: 0 })
        }
        keep(retained)
        copied = last + 1
      }
    }
    if (shifted) {
      while (copied < old.length) {
        keep(old[copied++])
      }
      this.lines = lines
    }

    for (const change of update.lineChanges) {
      // Pierre scans through the first line whose outgoing state converged.
      const end = change.newEndLine === update.lineCount ? update.lineCount : change.newEndLine - 1
      for (let i = change.newStartLine; i < end; i++) {
        this.lines[i].epoch++
      }
    }
    return tokenizer
  }

  // Monaco sends one event's changes bottom to top in pre-edit coordinates.
  spliceLines(changes: readonly Monaco.editor.IModelContentChange[]): void {
    const replacements: LineReplacement[] = []
    // A group's text is lines[first] up to column, then parts in reverse; each line is split once.
    let parts: string[] = []
    let group: { first: number; last: number; column: number } | undefined
    const flush = (): void => {
      if (group) {
        const text =
          this.lines[group.first].text.slice(0, group.column) + parts.toReversed().join('')
        replacements.push({ ...group, text: text.split(/\r\n|\r|\n/).map(sanitize) })
      }
      parts = []
    }
    for (const { range, text } of changes) {
      const first = range.startLineNumber - 1
      if (first >= this.lines.length) {
        continue
      }
      const end = range.endLineNumber - 1
      const column = range.startColumn - 1
      if (group?.first === end) {
        parts.push(this.lines[end].text.slice(range.endColumn - 1, group.column), text)
        group = { first, last: group.last, column }
      } else if (end >= this.lines.length) {
        // The rest has not been tokenized yet. Drop it and resume at the first changed line.
        flush()
        group = { first, last: this.lines.length - 1, column }
      } else {
        flush()
        parts.push(this.lines[end].text.slice(range.endColumn - 1), text)
        group = { first, last: end, column }
      }
    }
    flush()
    if (replacements.length > 0) {
      this.replace(replacements.toReversed())
    }
  }
}

class PierreTokenizerState implements Monaco.languages.IState {
  constructor(
    readonly session: PierreLineSession,
    readonly line: Line = session.start,
    readonly epoch: number = line.epoch
  ) {}

  orcaSpliceLines(changes: readonly Monaco.editor.IModelContentChange[]): void {
    try {
      this.session.spliceLines(changes)
    } catch {
      // An edit must survive a lexer failure. Rebuild the invalid suffix on demand.
      for (const change of changes) {
        this.session.lines.length = Math.min(
          this.session.lines.length,
          change.range.startLineNumber - 1
        )
      }
      disposeActiveTokenizer(this.session.id)
    }
  }

  clone(): PierreTokenizerState {
    return new PierreTokenizerState(this.session, this.line, this.epoch)
  }

  equals(other: Monaco.languages.IState): boolean {
    return (
      other instanceof PierreTokenizerState &&
      this.line === other.line &&
      this.epoch === other.epoch
    )
  }
}

function syncLine(
  runtime: PierreRuntime,
  session: PierreLineSession,
  lineIndex: number,
  sanitizedLine: string
): LiveTokenizer {
  if (lineIndex === session.lines.length) {
    session.lines.push({ text: sanitizedLine, index: lineIndex, epoch: 0 })
    const tokenizer = acquireTokenizer(runtime, session)
    if (tokenizer.lineCount === lineIndex) {
      const prevLine = lineIndex - 1
      const end = { line: prevLine, character: tokenizer.getLineLength(prevLine) }
      tokenizer.applyEdits([{ range: { start: end, end }, newText: `\n${sanitizedLine}` }])
    }
    return tokenizer
  }
  return session.lines[lineIndex].text === sanitizedLine
    ? acquireTokenizer(runtime, session)
    : session.replace([{ first: lineIndex, last: lineIndex, text: [sanitizedLine] }])
}

export function forEachPierreToken(
  tokenizer: LiveTokenizer,
  lineIndex: number,
  tokenNames: readonly string[],
  visit: (start: number, end: number, name: string) => void
): void {
  const { data, format } = tokenizer.getLineRecords(lineIndex)
  const packed = format === 'packed24'
  let start = 0
  for (let i = 0; i < data.length; i += packed ? 1 : 2) {
    const end = packed ? data[i] & 0xffffff : data[i]
    if (end > start) {
      const id = packed ? data[i] >>> 24 : data[i + 1]
      visit(start, end, tokenNames[id] ?? 'none')
      start = end
    }
  }
}

function readLineTokens(
  tokenizer: LiveTokenizer,
  lineIndex: number,
  tokenNames: readonly string[],
  mapTokenName: (tokenName: string) => string
): Monaco.languages.IToken[] {
  const tokens: Monaco.languages.IToken[] = []
  let lastScope: string | undefined
  forEachPierreToken(tokenizer, lineIndex, tokenNames, (startIndex, _end, name) => {
    const scope = mapTokenName(name)
    if (scope !== lastScope) {
      tokens.push({ startIndex, scopes: scope })
      lastScope = scope
    }
  })
  return tokens
}

export function createPierreTokensProviderFromRuntime(
  runtime: PierreRuntime,
  lang: Lang,
  mapTokenName: (tokenName: string) => string,
  readTokens?: PierreLineTokenReader
): Monaco.languages.TokensProvider {
  const fallbackScope = mapTokenName('none')
  return {
    getInitialState() {
      return new PierreTokenizerState(new PierreLineSession(lang, runtime))
    },
    tokenize(line, state) {
      const prev =
        state instanceof PierreTokenizerState
          ? state
          : new PierreTokenizerState(new PierreLineSession(lang, runtime))
      const lineIndex = prev.line.index + 1
      if (lineIndex > prev.session.lines.length) {
        return {
          endState: prev,
          tokens: line ? [{ startIndex: 0, scopes: fallbackScope }] : []
        }
      }
      const sanitizedLine = sanitize(line)
      const tokenizer = syncLine(runtime, prev.session, lineIndex, sanitizedLine)
      const tokens =
        line.length > MAX_TOKENIZED_LINE_LENGTH
          ? [{ startIndex: 0, scopes: fallbackScope }]
          : readTokens
            ? readTokens(tokenizer, lineIndex, sanitizedLine, runtime.tokenNames)
            : readLineTokens(tokenizer, lineIndex, runtime.tokenNames, mapTokenName)
      return {
        endState: new PierreTokenizerState(prev.session, prev.session.lines[lineIndex]),
        tokens
      }
    }
  }
}

export async function createPierreTokensProvider(
  lang: Lang,
  mapTokenName?: (tokenName: string) => string,
  readTokens?: PierreLineTokenReader
): Promise<Monaco.languages.TokensProvider> {
  const runtime = await loadPierreRuntime()
  return createPierreTokensProviderFromRuntime(
    runtime,
    lang,
    mapTokenName ?? defaultPierreScopeMapper(lang),
    readTokens
  )
}
