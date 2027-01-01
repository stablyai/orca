import { RuntimeClientError } from '../runtime/connection/types'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { unknownCommandData, unknownFlagData } from '../discovery/command-suggestion'
import { specPaths, type CommandSpec } from '../discovery/command-spec'
import {
  CLI_BOOLEAN_FLAGS,
  CLI_GLOBAL_FLAGS,
  CLI_GLOBAL_VALUE_FLAGS,
  findCliCommandIndex,
  isCliSwitchValueOn
} from '../../shared/cli/cli-argument-boundary'

export type ParsedArgs = {
  commandPath: string[]
  flags: Map<string, string | boolean>
  positionalFlagConflicts?: string[]
  repeatedSingleUseFlag?: string
}

const GLOBAL_FLAGS = CLI_GLOBAL_FLAGS
const GLOBAL_VALUE_FLAGS = new Set(CLI_GLOBAL_VALUE_FLAGS)
/** Global flags a local-only command offers; it still accepts the remote selectors, only to refuse them. */
export const LOCAL_COMMAND_FLAGS = GLOBAL_FLAGS.filter((flag) => !GLOBAL_VALUE_FLAGS.has(flag))
const GLOBAL_SWITCHES = new Set(LOCAL_COMMAND_FLAGS)
const BOOLEAN_FLAGS = CLI_BOOLEAN_FLAGS

export const REPEATED_FLAG_SEPARATOR = '\u0000'

function setFlagValue(
  flags: Map<string, string | boolean>,
  name: string,
  value: string,
  repeatable: ReadonlySet<string>,
  preserveMissingValueFlags?: readonly string[],
  isBoolean = false
): void {
  const existing = flags.get(name)
  if ((existing === true || existing === '') && preserveMissingValueFlags?.includes(name)) {
    return
  }
  // A later value must not erase an earlier missing repeatable-string value.
  if (existing === true && repeatable.has(name) && !isBoolean) {
    return
  }
  if (typeof existing === 'string' && repeatable.has(name)) {
    flags.set(name, `${existing}${REPEATED_FLAG_SEPARATOR}${value}`)
    return
  }
  flags.set(name, value)
}

// Prefer the longest path so command groups cannot shadow leaf commands.
function specForPathPrefix(
  specs: readonly CommandSpec[],
  path: readonly string[]
): CommandSpec | undefined {
  let best: { spec: CommandSpec; length: number } | undefined
  for (const spec of specs) {
    for (const candidate of specPaths(spec)) {
      if (
        candidate.length <= path.length &&
        candidate.every((part, index) => part === path[index]) &&
        (!best || candidate.length > best.length)
      ) {
        best = { spec, length: candidate.length }
      }
    }
  }
  return best?.spec
}

function isBooleanFlag(flag: string, spec: CommandSpec | undefined): boolean {
  return (
    !spec?.valueFlags?.includes(flag) &&
    (BOOLEAN_FLAGS.has(flag) || spec?.booleanFlags?.includes(flag) === true)
  )
}

export function parseArgs(
  argv: string[],
  commandPaths?: readonly string[][],
  specs: readonly CommandSpec[] = []
): ParsedArgs {
  const commandPath: string[] = []
  const flagEntries: [string, string | boolean][] = []
  const commandIndex = findCliCommandIndex(argv, commandPaths ?? [])

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--') {
      commandPath.push(...argv.slice(i + 1))
      break
    }
    if (token === '-h' || token === '--h') {
      flagEntries.push(['help', true])
      continue
    }
    if (!token.startsWith('--')) {
      commandPath.push(token)
      continue
    }

    const assignment = token.slice(2)
    // --flag=value permits values starting with -- without treating them as another flag.
    const equalsIndex = assignment.indexOf('=')
    if (equalsIndex !== -1) {
      const name = assignment.slice(0, equalsIndex)
      const value = assignment.slice(equalsIndex + 1)
      // Why: handlers test global switches with flags.has, so `--json=false` must clear the flag.
      flagEntries.push([name, GLOBAL_SWITCHES.has(name) ? isCliSwitchValueOn(value) : value])
      continue
    }

    const flag = assignment
    const spec = specForPathPrefix(specs, commandPath)
    if (isBooleanFlag(flag, spec)) {
      flagEntries.push([flag, true])
      continue
    }
    // Pre-command flags must not consume a registered command path.
    if (commandPath.length === 0 && i + 1 === commandIndex) {
      flagEntries.push([flag, true])
      continue
    }
    const hasNext = i + 1 < argv.length
    const next = argv[i + 1]
    // Why: `-h` after a flag that takes a value is a help request, not the value.
    if (!hasNext || next === '-h' || next.startsWith('--')) {
      flagEntries.push([flag, true])
      continue
    }
    flagEntries.push([flag, next])
    i += 1
  }

  const commandSpec = specForPathPrefix(specs, commandPath)
  const repeatable = new Set(commandSpec?.repeatableFlags)
  const flags = new Map<string, string | boolean>()
  const parsed: ParsedArgs = { commandPath, flags }
  for (const [name, value] of flagEntries) {
    // Report the conflict in validation, once --help and --json have been parsed.
    if (commandSpec?.singleUseFlags?.includes(name) && flags.has(name)) {
      parsed.repeatedSingleUseFlag ??= name
      continue
    }
    if (typeof value === 'string') {
      setFlagValue(
        flags,
        name,
        value,
        repeatable,
        commandSpec?.preserveMissingValueFlags,
        isBooleanFlag(name, commandSpec)
      )
    } else if (value) {
      // Why: a later bare switch must not hide `--secure=false` from the does-not-take-a-value check.
      if (!(typeof flags.get(name) === 'string' && isBooleanFlag(name, commandSpec))) {
        flags.set(name, true)
      }
    } else {
      flags.delete(name)
    }
  }
  return parsed
}

export function resolveHelpPath(parsed: ParsedArgs): string[] | null {
  if (parsed.commandPath[0] === 'help') {
    return parsed.commandPath.slice(1)
  }
  if (parsed.flags.has('help')) {
    return parsed.commandPath
  }
  return null
}

export function matches(actual: string[], expected: string[]): boolean {
  return (
    actual.length === expected.length && actual.every((value, index) => value === expected[index])
  )
}

export function supportsBrowserPageFlag(spec: Pick<CommandSpec, 'browserPageTarget'>): boolean {
  return spec.browserPageTarget === true
}

export function effectiveAllowedFlags(spec: CommandSpec): string[] {
  if (spec.argumentMode === 'passthrough') {
    return []
  }
  return [
    ...new Set([
      ...GLOBAL_FLAGS,
      ...spec.allowedFlags,
      ...(supportsBrowserPageFlag(spec) ? ['page'] : [])
    ])
  ]
}

export function isCommandGroup(specs: CommandSpec[], commandPath: string[]): boolean {
  if (commandPath.length === 0) {
    return false
  }
  // Hidden commands count: a group typed by name answers with its help, not "Unknown command".
  return specs.some((spec) =>
    specPaths(spec).some(
      (candidate) =>
        candidate.length > commandPath.length &&
        matches(candidate.slice(0, commandPath.length), commandPath)
    )
  )
}

export function normalizeCommandPositionals(specs: CommandSpec[], parsed: ParsedArgs): ParsedArgs {
  for (const spec of specs) {
    const positionalArgs = spec.positionalArgs ?? []
    // Alias-only paths still need canonicalization without positional arguments.
    if (positionalArgs.length === 0 && !spec.aliases && !spec.retiredPaths) {
      continue
    }
    for (const base of specPaths(spec)) {
      // Zero positionals still permit an exact alias match.
      const positionalCount = parsed.commandPath.length - base.length
      if (
        positionalCount < 0 ||
        (!spec.variadicPositional && positionalCount > positionalArgs.length)
      ) {
        continue
      }
      if (!matches(parsed.commandPath.slice(0, base.length), base)) {
        continue
      }
      const flags = new Map(parsed.flags)
      const values = parsed.commandPath.slice(base.length)
      // Record ambiguity here; validation reports it through the CLI error formatter.
      const providedPositionals = values.map(
        (_, index) => positionalArgs[Math.min(index, positionalArgs.length - 1)]
      )
      const positionalFlagConflicts = providedPositionals.filter((name) => flags.has(name))
      values.forEach((value, index) => {
        const name = providedPositionals[index]
        if (!parsed.flags.has(name)) {
          setFlagValue(flags, name, value, new Set(spec.repeatableFlags ?? []))
        }
      })
      return { ...parsed, commandPath: spec.path, flags, positionalFlagConflicts }
    }
  }
  return parsed
}

export function findCommandSpec(
  specs: CommandSpec[],
  commandPath: string[]
): CommandSpec | undefined {
  return specs.find((spec) => specPaths(spec).some((candidate) => matches(candidate, commandPath)))
}

/** A mistyped settings VALUE can be a secret in any place, so this error repeats none of the words. */
function refuseMistypedSettings(spec: CommandSpec | undefined, parsed: ParsedArgs): void {
  const { flags } = parsed
  const complete = spec?.path[1] !== 'set' || (flags.has('key') && flags.has('value'))
  const allowed = spec && effectiveAllowedFlags(spec)
  if (complete && allowed && [...flags.keys()].every((flag) => allowed.includes(flag))) {
    return
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Cannot read this settings command. The words are not shown, because VALUE can be a secret. Use \`orca settings get [KEY]\` or \`orca settings set KEY VALUE\`, and put both quotes around text, for example '"--verbose"' or '"two words"'.`
  )
}

export function validateCommandAndFlags(specs: CommandSpec[], parsed: ParsedArgs): void {
  const spec = findCommandSpec(specs, parsed.commandPath)
  if (parsed.commandPath[0] === 'settings' && parsed.commandPath.length > 1) {
    refuseMistypedSettings(spec, parsed)
  }
  if (!spec) {
    const path = parsed.commandPath.join(' ')
    // A real group is not a typo; point at its help instead of unrelated suggestions.
    if (isCommandGroup(specs, parsed.commandPath)) {
      const command = resolveInvokedCliCommand()
      throw new RuntimeClientError(
        'invalid_argument',
        `Missing subcommand for: ${command} ${path}`,
        {
          suggestions: [],
          nextSteps: [`Run \`${command} ${path} --help\` to list its commands.`]
        }
      )
    }
    throw new RuntimeClientError(
      'invalid_argument',
      `Unknown command: ${path}`,
      unknownCommandData(specs, parsed.commandPath)
    )
  }

  if (parsed.repeatedSingleUseFlag) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Pass --${parsed.repeatedSingleUseFlag} only once for ${spec.path.join(' ')}.`
    )
  }

  if (parsed.positionalFlagConflicts && parsed.positionalFlagConflicts.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Pass ${parsed.positionalFlagConflicts
        .map((flag) => `--${flag}`)
        .join(', ')} either positionally or as a flag, not both.`
    )
  }

  const pageAllowed = supportsBrowserPageFlag(spec)
  const repeatable = new Set(spec.repeatableFlags)
  for (const [flag, value] of parsed.flags) {
    const isGlobalFlag = GLOBAL_FLAGS.includes(flag)
    if (GLOBAL_VALUE_FLAGS.has(flag) && (typeof value !== 'string' || value.length === 0)) {
      throw new RuntimeClientError('invalid_argument', `Flag --${flag} requires a value.`)
    }
    if (!isGlobalFlag && !spec.allowedFlags.includes(flag) && !(flag === 'page' && pageAllowed)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown flag --${flag} for command: ${spec.path.join(' ')}`,
        unknownFlagData(flag, effectiveAllowedFlags(spec), spec.path.join(' '))
      )
    }
    // Why: handlers read `--enter=true` as absent and `--all=false` as present.
    if (typeof value === 'string' && isBooleanFlag(flag, spec)) {
      throw new RuntimeClientError('invalid_argument', `--${flag} does not take a value.`)
    }
    if (repeatable.has(flag) && !isBooleanFlag(flag, spec) && typeof value !== 'string') {
      throw new RuntimeClientError('invalid_argument', `Flag --${flag} requires a value.`)
    }
  }
}
