/** Hermes' own profile id rule (hermes_cli/profiles.py); `default` names the root, not a folder. */
export const HERMES_PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

// <root>/state.db is the default profile's store; <root>/profiles/<name>/state.db a named profile's.
// Session History rows name one conversation in it as `<store>#<session id>`.
const HERMES_STATE_DB = /(?:[\\/]profiles[\\/]([^\\/]+))?[\\/]state\.db(?:#[^\\/]+)?$/i

/** `-p <profile>` for a session in that profile's store: bare `hermes` follows the sticky
 *  `hermes profile use` choice, which may be another profile. Profile ids are literal in every shell. */
export function hermesStateDbProfileArgs(stateDbPath: string | null | undefined): string[] {
  const match = stateDbPath?.match(HERMES_STATE_DB)
  if (!match) {
    return []
  }
  const profile = match[1] ?? 'default'
  return profile === 'default' || HERMES_PROFILE_NAME.test(profile) ? ['-p', profile] : []
}

/** The Hermes root a home belongs to: named profiles live at <root>/profiles/<name>. */
export function hermesProfileRoot(home: string): string {
  const match = home.match(/^(.*)[\\/]profiles[\\/][^\\/]+[\\/]?$/)
  return match?.[1] || home
}

const VALUE_FLAGS = new Set(
  '-p --profile -m --model --provider --reasoning -t --toolsets -r --resume -s --skills --usage-file --in --cpu-profile -q --query --query-file --image --base-url --api-key --format --max-turns --run-budget --source -z --oneshot'.split(
    ' '
  )
)

export function hermesOptionTakesValue(args: readonly string[], index: number): boolean {
  const option = args[index]
  return (
    VALUE_FLAGS.has(option) ||
    ((option === '-c' || option === '--continue') &&
      args[index + 1] !== undefined &&
      !args[index + 1].startsWith('-'))
  )
}

/** The first `-p`/`--profile` before `--`, skipping flag values as Hermes' `scan_profile_flag` does. */
export function parseHermesProfileFlag(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      return null
    }
    const joined = token.startsWith('--profile=')
    const value =
      token === '-p' || token === '--profile'
        ? args[index + 1]
        : joined
          ? token.slice('--profile='.length)
          : undefined
    if (value === undefined) {
      if (hermesOptionTakesValue(args, index)) {
        index++
      }
      continue
    }
    const profile = value.trim().toLowerCase()
    if (HERMES_PROFILE_NAME.test(profile)) {
      return profile
    }
    // Hermes leaves a value that reads as another tool's option (`-p no:xdist`) to that tool.
    if (!joined && (value.startsWith('-') || value.includes(':'))) {
      return null
    }
    throw new Error(`Hermes profile name '${value}' is invalid`)
  }
  return null
}
