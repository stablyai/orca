import type * as Monaco from 'monaco-editor'
import type { Lang, LiveTokenizer, Theme } from '@pierre/highlights/core'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import { defaultPierreScopeMapper } from './pierre-scope-map'

export { defaultPierreScopeMapper }

// Match Monaco's default editor.maxTokenizationLineLength so huge minified lines stay fast.
const MAX_TOKENIZED_LINE_LENGTH = 20_000
// Cap live WASM instances across open models; evicted sessions rehydrate lazily from their lines.
const MAX_ACTIVE_TOKENIZERS = 16

const MINIMAL_THEME: Theme = { name: 'monaco', appearance: 'dark', style: {} }

type PierreRuntime = {
  LiveTokenizer: typeof LiveTokenizer
  tokenNames: readonly string[]
}

let runtimePromise: Promise<PierreRuntime> | undefined

function loadPierreRuntime(): Promise<PierreRuntime> {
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
    code: session.lines.join('\n'),
    tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
  })
  activeTokenizers.set(session, tokenizer)
  return tokenizer
}

/** Per-model line buffer and outgoing-state epochs backing Monaco's stateless TokensProvider API. */
class PierreLineSession {
  readonly lines: string[] = []
  readonly stateEpochs: number[] = []

  constructor(readonly lang: Lang) {}
}

class PierreTokenizerState implements Monaco.languages.IState {
  constructor(
    readonly session: PierreLineSession,
    readonly lineIndex: number,
    readonly stateEpoch: number
  ) {}

  clone(): PierreTokenizerState {
    return new PierreTokenizerState(this.session, this.lineIndex, this.stateEpoch)
  }

  equals(other: Monaco.languages.IState): boolean {
    if (!(other instanceof PierreTokenizerState)) {
      return false
    }
    return (
      this.session === other.session &&
      this.lineIndex === other.lineIndex &&
      this.stateEpoch === other.stateEpoch
    )
  }
}

function syncLine(
  runtime: PierreRuntime,
  session: PierreLineSession,
  lineIndex: number,
  sanitizedLine: string
): LiveTokenizer {
  const isNewSession = session.lines.length === 0
  if (lineIndex === session.lines.length) {
    session.lines.push(sanitizedLine)
    session.stateEpochs.push(0)
    const tokenizer = acquireTokenizer(runtime, session)
    if (!isNewSession && tokenizer.lineCount === lineIndex) {
      const prevLine = lineIndex - 1
      const prevCol = tokenizer.getLineLength(prevLine)
      tokenizer.applyEdits([
        {
          range: {
            start: { line: prevLine, character: prevCol },
            end: { line: prevLine, character: prevCol }
          },
          newText: `\n${sanitizedLine}`
        }
      ])
    }
    return tokenizer
  }

  const tokenizer = acquireTokenizer(runtime, session)
  const previousLine = session.lines[lineIndex]
  if (previousLine === sanitizedLine) {
    return tokenizer
  }
  session.lines[lineIndex] = sanitizedLine
  const update = tokenizer.applyEdits([
    {
      range: {
        start: { line: lineIndex, character: 0 },
        end: { line: lineIndex, character: previousLine.length }
      },
      newText: sanitizedLine
    }
  ])

  let maxEndLine = lineIndex + 1
  for (const change of update.lineChanges) {
    if (change.newEndLine > maxEndLine) {
      maxEndLine = change.newEndLine
    }
  }
  // When LiveTokenizer re-tokenized past this line, its outgoing state changed; bump epochs until convergence.
  if (maxEndLine > lineIndex + 1) {
    const lastChangedOutgoing = maxEndLine >= tokenizer.lineCount ? maxEndLine - 1 : maxEndLine - 2
    for (let index = lineIndex; index <= lastChangedOutgoing; index += 1) {
      session.stateEpochs[index] = (session.stateEpochs[index] ?? 0) + 1
    }
  }
  return tokenizer
}

function readLineTokens(
  tokenizer: LiveTokenizer,
  lineIndex: number,
  tokenNames: readonly string[],
  mapTokenName: (tokenName: string) => string
): Monaco.languages.IToken[] {
  const records = tokenizer.getLineRecords(lineIndex)
  const { data, format } = records
  if (data.length === 0) {
    return []
  }
  const tokens: Monaco.languages.IToken[] = []
  let startIndex = 0
  let lastScope: string | undefined

  if (format === 'packed24') {
    for (let index = 0; index < data.length; index += 1) {
      const word = data[index]
      const endIndex = word & 0xffffff
      if (endIndex > startIndex) {
        const scope = mapTokenName(tokenNames[word >>> 24] ?? 'none')
        if (scope !== lastScope) {
          tokens.push({ startIndex, scopes: scope })
          lastScope = scope
        }
        startIndex = endIndex
      }
    }
  } else {
    for (let index = 0; index < data.length; index += 2) {
      const endIndex = data[index]
      if (endIndex > startIndex) {
        const scope = mapTokenName(tokenNames[data[index + 1]] ?? 'none')
        if (scope !== lastScope) {
          tokens.push({ startIndex, scopes: scope })
          lastScope = scope
        }
        startIndex = endIndex
      }
    }
  }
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
      return new PierreTokenizerState(new PierreLineSession(lang), -1, 0)
    },
    tokenize(line, state) {
      const prev =
        state instanceof PierreTokenizerState
          ? state
          : new PierreTokenizerState(new PierreLineSession(lang), -1, 0)
      const lineIndex = prev.lineIndex + 1
      if (lineIndex > prev.session.lines.length) {
        return {
          endState: prev,
          tokens: line ? [{ startIndex: 0, scopes: fallbackScope }] : []
        }
      }
      if (line.length > MAX_TOKENIZED_LINE_LENGTH) {
        // Keep lexer state intact without feeding huge minified lines into WASM.
        syncLine(runtime, prev.session, lineIndex, '')
        return {
          endState: new PierreTokenizerState(
            prev.session,
            lineIndex,
            prev.session.stateEpochs[lineIndex] ?? 0
          ),
          tokens: [{ startIndex: 0, scopes: fallbackScope }]
        }
      }
      // LiveTokenizer treats lone \r as a line break while Monaco already split the line.
      const sanitizedLine = line.includes('\r') ? line.replace(/\r/g, ' ') : line
      const tokenizer = syncLine(runtime, prev.session, lineIndex, sanitizedLine)
      const tokens = readLineTokens(tokenizer, lineIndex, runtime.tokenNames, mapTokenName)
      return {
        endState: new PierreTokenizerState(
          prev.session,
          lineIndex,
          prev.session.stateEpochs[lineIndex] ?? 0
        ),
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
