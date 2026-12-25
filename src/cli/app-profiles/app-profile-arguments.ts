import { reportCliError } from '../output/cli-error'
import { runProfilesCreate } from './app-profile-create'
import { selectAppProfile } from './app-profile-selection'

/**
 * `--profile <id>` before the command selects an app profile, before any parse or check. Returns
 * the rest of argv, or null when the command is done: `orca profiles create` is a hidden local
 * command.
 */
export function takeAppProfileArgs(argv: string[]): string[] | null {
  try {
    const rest = selectAppProfile(argv)
    if (rest[0] === 'profiles' && rest[1] === 'create') {
      runProfilesCreate(rest.slice(2))
      return null
    }
    return rest
  } catch (error) {
    reportCliError(error, argv.includes('--json'))
    process.exitCode = 1
    return null
  }
}
