import { Registry, type IGrammar, type IOnigLib, type IRawGrammar } from 'shiki/textmate'
import type { PluginGrammarArtifact } from '#shared/plugins/artifacts/plugin-syntax-artifact'
import type { Oniguruma } from './oniguruma'

// Why: one regex scan over a line cannot be interrupted, and its cost grows with the square of the line's length.
export const MAX_TOKENIZED_LINE_LENGTH = 1000
// Why: TextMate checks this between regex scans, so a pathological line ends instead of freezing the window.
const LINE_TIME_LIMIT_MS = 50
const LINE_ATTEMPTS = 3

export function onigLibrary(oniguruma: Oniguruma): IOnigLib {
  return {
    createOnigScanner: (sources) =>
      new oniguruma.OnigScanner(
        sources.map((source) => (typeof source === 'string' ? source : source.source))
      ),
    createOnigString: (text) => new oniguruma.OnigString(text)
  }
}

/** Compiles a language's grammar once. An include naming a scope outside the plugin resolves to
 *  nothing, so that region stays plain instead of the grammar failing. Null when it can't load. */
export function compilePluginGrammar(
  scopeName: string,
  grammars: readonly PluginGrammarArtifact[],
  onigLib: IOnigLib
): { grammar: IGrammar; dispose: () => void } | null {
  const byScope = new Map(grammars.map((grammar) => [grammar.scopeName, grammar]))
  const registry = new Registry({
    onigLib,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main validated each grammar's shape, and TextMate fills in the $self/$base entries IRawGrammar's type requires.
    loadGrammar: (scope) => (byScope.get(scope) as IRawGrammar | undefined) ?? null
  })
  try {
    const grammar = registry.loadGrammar(scopeName)
    if (grammar) {
      return { grammar, dispose: () => registry.dispose() }
    }
  } catch {
    // Why: TextMate throws when the root scope has no grammar; that is "unavailable".
  }
  registry.dispose()
  return null
}

/**
 * Runs `tokenize` on `line` under the per-line limits. Null when the line is
 * too long or keeps running out of time.
 */
export function tokenizeLineWithinLimits<Result extends { stoppedEarly: boolean }>(
  line: string,
  tokenize: (line: string, timeLimitMs: number) => Result,
  attempts = LINE_ATTEMPTS
): Result | null {
  if (line.length > MAX_TOKENIZED_LINE_LENGTH) {
    return null
  }
  let result = tokenize(line, LINE_TIME_LIMIT_MS)
  // Why: the first lines through a grammar also compile its regexes, which happens only once.
  for (let attempt = 1; result.stoppedEarly && attempt < attempts; attempt += 1) {
    result = tokenize(line, LINE_TIME_LIMIT_MS)
  }
  return result.stoppedEarly ? null : result
}
