import { isPlainRecord } from '../../../../shared/validation/plain-record'

const TOP_LEVEL_URL_NAV_COMMANDS = new Set(['open', 'goto', 'navigate'])
export const BATCH_OPTIONS: ReadonlySet<string> = new Set(['--bail', '--json', '--omit-command'])
const META_EXIT_FLAGS = new Set(['--help', '-h', '--version', '-V'])

export function hasMetaExitFlag(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') {
      return false
    }
    if (META_EXIT_FLAGS.has(arg)) {
      return true
    }
  }
  return false
}

// Matches agent-browser 0.43.0's batch splitter: space-only delimiter, no trimming of tabs, backslash escapes outside single quotes, trailing lone backslash dropped.
export function parseBatchStepTokens(step: string): string[] {
  const tokens: string[] = []
  let value = ''
  let quote: "'" | '"' | null = null
  let escaped = false
  for (const char of step) {
    if (escaped) {
      value += char
      escaped = false
    } else if (char === '\\' && quote !== "'") {
      escaped = true
    } else if (quote) {
      if (char === quote) {
        quote = null
      } else {
        value += char
      }
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === ' ') {
      if (value.length > 0) {
        tokens.push(value)
        value = ''
      }
    } else {
      value += char
    }
  }
  if (value.length > 0) {
    tokens.push(value)
  }
  return tokens
}

export function extractBatchSteps(args: readonly string[]): {
  rawSteps: string[]
  nonEmptySteps: string[]
} {
  const rawSteps = args.slice(1).filter((token) => !BATCH_OPTIONS.has(token))
  const nonEmptySteps = rawSteps.filter((token) => parseBatchStepTokens(token).length > 0)
  return { rawSteps, nonEmptySteps }
}

/** Resolves the parsed argv tokens for one successful `agent-browser batch` outcome entry. */
export function resolveBatchOutcomeTokens(
  outcome: Record<string, unknown>,
  outcomeIndex: number,
  rawSteps: readonly string[],
  nonEmptySteps: readonly string[]
): string[] {
  if (Array.isArray(outcome.command) && outcome.command.every((t) => typeof t === 'string')) {
    return outcome.command.filter((t) => t.length > 0)
  }
  if (typeof outcome.index === 'number' && Number.isInteger(outcome.index)) {
    const indexed = rawSteps[outcome.index]
    if (indexed !== undefined) {
      return parseBatchStepTokens(indexed)
    }
  }
  const fallback = nonEmptySteps[outcomeIndex]
  return fallback ? parseBatchStepTokens(fallback) : []
}

function singleCommandFrameEffect(tokens: readonly string[]): 'child' | 'main' | 'unchanged' {
  if (tokens[0] === 'frame') {
    const target = tokens[1] === '--' ? tokens[2] : tokens[1]
    return target === 'main' ? 'main' : 'child'
  }
  // Only navigation with an explicit URL resets agent-browser's frame scope; bare `open` reuses the active frame.
  if (
    tokens[0] &&
    TOP_LEVEL_URL_NAV_COMMANDS.has(tokens[0]) &&
    tokens.slice(1).some((arg) => arg.length > 0 && !arg.startsWith('-'))
  ) {
    return 'main'
  }
  return 'unchanged'
}

/** Determines whether a raw `exec` command switches into a child frame, returns to `frame main`, or leaves frame scope alone. */
export function resolvePassthroughFrameScopeEffect(
  args: readonly string[],
  result?: unknown,
  failed = false
): 'child' | 'main' | 'unchanged' {
  if (hasMetaExitFlag(args)) {
    return 'unchanged'
  }
  if (args[0] !== 'batch') {
    return failed ? 'unchanged' : singleCommandFrameEffect(args)
  }
  const { rawSteps, nonEmptySteps } = extractBatchSteps(args)
  if (failed) {
    // On a failed batch we may have entered a child frame before aborting; never clear scope.
    return nonEmptySteps.some(
      (step) => singleCommandFrameEffect(parseBatchStepTokens(step)) === 'child'
    )
      ? 'child'
      : 'unchanged'
  }
  const tokenLists = Array.isArray(result)
    ? result.flatMap((outcome, i) =>
        isPlainRecord(outcome) && outcome.success === true
          ? [resolveBatchOutcomeTokens(outcome, i, rawSteps, nonEmptySteps)]
          : []
      )
    : nonEmptySteps.map(parseBatchStepTokens)
  let effect: 'child' | 'main' | 'unchanged' = 'unchanged'
  for (const tokens of tokenLists) {
    const stepEffect = singleCommandFrameEffect(tokens)
    if (stepEffect !== 'unchanged') {
      effect = stepEffect
    }
  }
  return effect
}
