import type { CommandSpec } from '../discovery/command-spec'
import { reportCliError } from '../output/cli-error'
import { cliErrorExitCode } from '../output/cli-exit-code'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeCommandPositionals, parseArgs, type ParsedArgs } from './args'

/**
 * The command after a standalone `--`, which `orca keys run` runs. Split off before flag parsing so
 * the program's own flags are never read as Orca's.
 */
let trailing: string[] | null = null

export function splitTrailingCommand(argv: readonly string[]): string[] {
  const index = argv.indexOf('--')
  if (index === -1) {
    trailing = null
    return [...argv]
  }
  trailing = argv.slice(index + 1)
  return argv.slice(0, index)
}

/** Null when the command line had no `--`. */
export function trailingCommand(): string[] | null {
  return trailing
}

export function parseCommandLine(
  argv: readonly string[],
  specs: CommandSpec[],
  paths: string[][]
): ParsedArgs {
  return normalizeCommandPositionals(specs, parseArgs(splitTrailingCommand(argv), paths, specs))
}

/**
 * Only `keys run` takes a command after `--`. Anywhere else it is refused here, before help or a
 * group listing could print and drop it. True when it refused.
 */
export function refuseStrayTrailingCommand(parsed: ParsedArgs): boolean {
  if (trailing === null || parsed.commandPath.join(' ') === 'keys run') {
    return false
  }
  const error = new RuntimeClientError('invalid_argument', '`--` is only used by `orca keys run`.')
  reportCliError(error, parsed.flags.has('json'), { commandPath: parsed.commandPath })
  process.exitCode = cliErrorExitCode(error, parsed.commandPath)
  return true
}
