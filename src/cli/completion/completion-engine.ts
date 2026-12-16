import {
  effectiveAllowedFlags,
  isBooleanFlag,
  LOCAL_COMMAND_FLAGS,
  matches,
  specForPathPrefix
} from '../arguments/args'
import { specPaths, type CommandSpec } from '../discovery/command-spec'
import { formatCommandFlagHelp } from '../discovery/help'
import {
  CLI_GLOBAL_FLAGS,
  findCliCommandIndex,
  isCliSwitchValueOn
} from '../../shared/cli/cli-argument-boundary'

const GLOBAL_SWITCHES = new Set(LOCAL_COMMAND_FLAGS)

export type CompletionCandidate = { value: string; description: string }

/** Bit flags the shell scripts read from the last output line, numbered as in Cobra. */
export const COMPLETION_DIRECTIVE = {
  default: 0,
  error: 1,
  noFileComp: 4
} as const

const HELP_COMMAND = { value: 'help', description: 'Show help for a command' }
const VERSION_FLAG = { value: '--version', description: 'Print the Orca CLI version' }
const PATH_LIKE = /path|dir|file|folder/i
const PATH_POSITIONALS = new Set(['source', 'target'])

export type CompletionResult = { candidates: CompletionCandidate[]; directive: number }

type WalkState = {
  commandPath: string[]
  usedFlags: Set<string>
  pendingValueFlag: string | null
}

// Mirrors parseArgs so each completed word lands where the real parser would put it.
function walkCompletedWords(specs: readonly CommandSpec[], allWords: readonly string[]): WalkState {
  const words = allWords.slice(0, -1)
  const commandPath: string[] = []
  const usedFlags = new Set<string>()
  const commandIndex = findCliCommandIndex(
    allWords,
    specs.flatMap((spec) => specPaths(spec))
  )
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    if (!word.startsWith('--')) {
      commandPath.push(word)
      continue
    }
    const assignment = word.slice(2)
    const equalsIndex = assignment.indexOf('=')
    const flag = equalsIndex === -1 ? assignment : assignment.slice(0, equalsIndex)
    // As in parseArgs, `--help=false` turns a global switch off and a later `--help` turns it back on.
    if (
      equalsIndex !== -1 &&
      GLOBAL_SWITCHES.has(flag) &&
      !isCliSwitchValueOn(assignment.slice(equalsIndex + 1))
    ) {
      usedFlags.delete(flag)
    } else {
      usedFlags.add(flag)
    }
    if (
      equalsIndex !== -1 ||
      isBooleanFlag(flag, specForPathPrefix(specs, commandPath)) ||
      (commandPath.length === 0 && i + 1 === commandIndex)
    ) {
      continue
    }
    if (i + 1 === words.length) {
      return { commandPath, usedFlags, pendingValueFlag: flag }
    }
    if (!words[i + 1].startsWith('--')) {
      i += 1
    }
  }
  return { commandPath, usedFlags, pendingValueFlag: null }
}

function subcommandCandidates(
  specs: readonly CommandSpec[],
  commandPath: readonly string[],
  current: string
): CompletionCandidate[] {
  const byWord = new Map<string, string>()
  for (const spec of specs) {
    if (spec.hidden === true) {
      continue
    }
    for (const path of specPaths(spec)) {
      if (
        path.length <= commandPath.length ||
        !matches(path.slice(0, commandPath.length), [...commandPath])
      ) {
        continue
      }
      const word = path[commandPath.length]
      if (!word.startsWith(current)) {
        continue
      }
      const isLeaf = path.length === commandPath.length + 1
      if (isLeaf || !byWord.has(word)) {
        byWord.set(word, isLeaf ? spec.summary : `${word} commands`)
      }
    }
  }
  return [...byWord].map(([value, description]) => ({ value, description }))
}

type FlagHelp = { placeholder: string; description: string }

// Help lines read `--name <placeholder>  Description`.
function flagHelp(flag: string, commandPath: readonly string[]): FlagHelp | null {
  const [first, ...rest] = formatCommandFlagHelp(flag, [...commandPath]).split(' ')
  if (first !== `--${flag}` && !first.startsWith(`--${flag}=`)) {
    return null
  }
  let start = 0
  while (start < rest.length && (rest[start] === '' || /[<>|]/.test(rest[start]))) {
    start += 1
  }
  return {
    placeholder: rest.slice(0, start).join(' '),
    description: rest.slice(start).join(' ').trim()
  }
}

function flagCandidates(
  spec: CommandSpec | undefined,
  usedFlags: ReadonlySet<string>,
  current: string
): CompletionCandidate[] {
  const flags = spec ? effectiveAllowedFlags(spec) : [...CLI_GLOBAL_FLAGS]
  const repeatable = new Set(spec?.repeatableFlags)
  return flags
    .filter(
      (flag) => (!usedFlags.has(flag) || repeatable.has(flag)) && `--${flag}`.startsWith(current)
    )
    .map((flag) => ({
      value: `--${flag}`,
      description: flagHelp(flag, spec?.path ?? [])?.description ?? ''
    }))
}

function valueCandidates(values: readonly string[], current: string): CompletionCandidate[] {
  return values
    .filter((value) => value.startsWith(current))
    .map((value) => ({ value, description: '' }))
}

function nextPositional(
  spec: CommandSpec | undefined,
  commandPath: readonly string[],
  usedFlags: Set<string>
): string | null {
  const specPath =
    spec && specPaths(spec).find((path) => matches(path, commandPath.slice(0, path.length)))
  if (!spec || !specPath) {
    return null
  }
  const positionals = spec.positionalArgs ?? []
  const index = commandPath.length - specPath.length
  positionals.slice(0, index).forEach((name) => usedFlags.add(name))
  if (index < positionals.length) {
    return usedFlags.has(positionals[index]) ? null : positionals[index]
  }
  return spec.variadicPositional ? (positionals.at(-1) ?? null) : null
}

// Files are offered for a value that may be a path, and for one whose help names no placeholder.
function flagValueDirective(flag: string, commandPath: readonly string[]): number {
  const placeholder = flagHelp(flag, commandPath)?.placeholder
  return !placeholder || PATH_LIKE.test(placeholder)
    ? COMPLETION_DIRECTIVE.default
    : COMPLETION_DIRECTIVE.noFileComp
}

function positionalDirective(name: string): number {
  return PATH_LIKE.test(name) || PATH_POSITIONALS.has(name)
    ? COMPLETION_DIRECTIVE.default
    : COMPLETION_DIRECTIVE.noFileComp
}

/** `words` follow the program name; the last one is under the cursor and may be empty. */
export function completeCommandLine(
  specs: readonly CommandSpec[],
  words: readonly string[]
): CompletionResult {
  const current = words.at(-1) ?? ''
  const { commandPath, usedFlags, pendingValueFlag } = walkCompletedWords(specs, words)
  const none = { candidates: [], directive: COMPLETION_DIRECTIVE.noFileComp }
  if (commandPath[0] === 'help') {
    return current.startsWith('-')
      ? none
      : {
          candidates: subcommandCandidates(specs, commandPath.slice(1), current),
          directive: none.directive
        }
  }
  const spec = specForPathPrefix(specs, commandPath)

  if (spec?.argumentMode === 'passthrough') {
    return { candidates: [], directive: COMPLETION_DIRECTIVE.default }
  }
  // Help ends the command line, as the parser prints help and ignores the rest.
  if (usedFlags.has('help')) {
    return none
  }
  // A value flag takes the next word unless that word is another flag.
  if (pendingValueFlag !== null && !current.startsWith('--')) {
    const values = spec?.completionValues?.[pendingValueFlag]
    return values
      ? { candidates: valueCandidates(values, current), directive: none.directive }
      : { candidates: [], directive: flagValueDirective(pendingValueFlag, commandPath) }
  }
  const positional = nextPositional(spec, commandPath, usedFlags)

  if (current.startsWith('-')) {
    const equalsIndex = current.indexOf('=')
    if (equalsIndex === -1) {
      const candidates = flagCandidates(spec, usedFlags, current)
      if (words.length === 1 && VERSION_FLAG.value.startsWith(current)) {
        candidates.push(VERSION_FLAG)
      }
      return { candidates, directive: none.directive }
    }
    const flag = current.slice(2, equalsIndex)
    const values = spec?.completionValues?.[flag]
    const flagPrefix = current.slice(0, equalsIndex + 1)
    return {
      candidates: valueCandidates(values ?? [], current.slice(equalsIndex + 1)).map(
        (candidate) => ({ ...candidate, value: `${flagPrefix}${candidate.value}` })
      ),
      directive: values ? none.directive : flagValueDirective(flag, commandPath)
    }
  }

  const candidates = subcommandCandidates(specs, commandPath, current)
  if (commandPath.length === 0 && HELP_COMMAND.value.startsWith(current)) {
    candidates.push(HELP_COMMAND)
  }
  if (positional === null) {
    return { candidates, directive: none.directive }
  }
  const values = spec?.completionValues?.[positional]
  if (values) {
    return {
      candidates: [...candidates, ...valueCandidates(values, current)],
      directive: none.directive
    }
  }
  return { candidates, directive: positionalDirective(positional) }
}

/** One candidate per line as `value<TAB>description`, then `:<directive>`. */
export function formatCompletionResult(result: CompletionResult): string {
  const lines = result.candidates.map(({ value, description }) =>
    description ? `${value}\t${description.replace(/[\t\n\r]+/g, ' ')}` : value
  )
  return `${[...lines, `:${result.directive}`].join('\n')}\n`
}
