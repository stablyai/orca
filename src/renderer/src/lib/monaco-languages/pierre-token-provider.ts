import type * as Monaco from 'monaco-editor'
import type { Lang, LiveTokenizer, Theme } from '@pierre/highlights/core'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import { defaultPierreScopeMapper } from './pierre-scope-map'

export { defaultPierreScopeMapper }

// Match Monaco's default editor.maxTokenizationLineLength so huge minified lines stay fast.
export const MAX_TOKENIZED_LINE_LENGTH = 20_000
// Cap live WASM instances across open models; evicted sessions rehydrate lazily from their lines.
const MAX_ACTIVE_TOKENIZERS = 16

export const MINIMAL_THEME: Theme = { name: 'monaco', appearance: 'dark', style: {} }

type PierreRuntime = {
  LiveTokenizer: typeof LiveTokenizer
  tokenNames: readonly string[]
}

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

const activeTokenizers = new Map<PierreLineSession, LiveTokenizer>()

function acquireTokenizer(runtime: PierreRuntime, session: PierreLineSession): LiveTokenizer {
  const existing = activeTokenizers.get(session)
  if (existing) {
    activeTokenizers.delete(session)
    activeTokenizers.set(session, existing)
    return existing
  }
  if (activeTokenizers.size >= MAX_ACTIVE_TOKENIZERS) {
    const oldest = activeTokenizers.entries().next().value
    if (oldest) {
      activeTokenizers.delete(oldest[0])
      oldest[1].dispose()
    }
  }
  const tokenizer = new runtime.LiveTokenizer({
    lang: session.lang,
    theme: MINIMAL_THEME,
    code: session.lines.map((line) => line.text).join('\n'),
    tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
  })
  activeTokenizers.set(session, tokenizer)
  return tokenizer
}

type Line = { text: string; index: number; epoch: number }

function sanitize(line: string): string {
  // Monaco has already split lines, but Pierre also treats lone CRs as breaks.
  return line.length > MAX_TOKENIZED_LINE_LENGTH ? '' : line.replaceAll('\r', ' ')
}

class PierreLineSession {
  lines: Line[] = []
  readonly start: Line = { text: '', index: -1, epoch: 0 }

  constructor(
    readonly lang: Lang,
    readonly runtime: PierreRuntime
  ) {}

  replace(first: number, last: number, replacement: string[]): LiveTokenizer {
    const tokenizer = acquireTokenizer(this.runtime, this)
    const update = tokenizer.applyEdits([
      {
        range: {
          start: { line: first, character: 0 },
          end: { line: last, character: this.lines[last].text.length }
        },
        newText: replacement.join('\n')
      }
    ])

    // Monaco retains the last affected end state and shifts the untouched suffix.
    const retained = this.lines[last]
    retained.text = replacement.at(-1)!
    if (first !== last || replacement.length > 1) {
      const inserted = replacement
        .slice(0, -1)
        .map((text, i) => ({ text, index: first + i, epoch: 0 }))
      this.lines = this.lines.slice(0, first).concat(inserted, this.lines.slice(last))
      for (let i = first + inserted.length; i < this.lines.length; i++) {
        this.lines[i].index = i
      }
    }

    for (const change of update.lineChanges) {
      // Pierre scans through the first line whose outgoing state converged.
      const end = change.newEndLine === update.lineCount ? update.lineCount : change.newEndLine - 1
      for (let i = retained.index; i < end; i++) {
        this.lines[i].epoch++
      }
    }
    return tokenizer
  }

  spliceLines({ range, text }: Monaco.editor.IModelContentChange): void {
    const first = range.startLineNumber - 1
    if (first >= this.lines.length) {
      return
    }
    const last = range.endLineNumber - 1
    if (last >= this.lines.length) {
      // The rest has not been tokenized yet. Resume at the first changed line.
      this.replace(first, this.lines.length - 1, [''])
      return
    }
    const before = this.lines[first].text.slice(0, range.startColumn - 1)
    const after = this.lines[last].text.slice(range.endColumn - 1)
    this.replace(first, last, (before + text + after).split(/\r\n|\r|\n/).map(sanitize))
  }
}

class PierreTokenizerState implements Monaco.languages.IState {
  constructor(
    readonly session: PierreLineSession,
    readonly line: Line = session.start,
    readonly epoch: number = line.epoch
  ) {}

  orcaSpliceLines(change: Monaco.editor.IModelContentChange): void {
    try {
      this.session.spliceLines(change)
    } catch {
      // An edit must survive a lexer failure. Rebuild the invalid suffix on demand.
      this.session.lines.length = Math.min(
        this.session.lines.length,
        change.range.startLineNumber - 1
      )
      activeTokenizers.get(this.session)?.dispose()
      activeTokenizers.delete(this.session)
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
    : session.replace(lineIndex, lineIndex, [sanitizedLine])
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
  mapTokenName: (tokenName: string) => string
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
      const tokenizer = syncLine(runtime, prev.session, lineIndex, sanitize(line))
      const tokens =
        line.length > MAX_TOKENIZED_LINE_LENGTH
          ? [{ startIndex: 0, scopes: fallbackScope }]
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
  prepareLine?: (line: string) => string
): Promise<Monaco.languages.TokensProvider> {
  const runtime = await loadPierreRuntime()
  const provider = createPierreTokensProviderFromRuntime(
    runtime,
    lang,
    mapTokenName ?? defaultPierreScopeMapper(lang)
  )
  return prepareLine
    ? { ...provider, tokenize: (line, state) => provider.tokenize(prepareLine(line), state) }
    : provider
}
