import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { isLocalEnvironmentSelector, LOCAL_ENVIRONMENT } from './local-environment-selector'

/** How this invocation chose a paired server: `label` names it, `flag` repeats it (absent when inherited from the environment). */
export type RemoteServerSelection = { label: string; flag?: string }

function environmentArgs(value: string): string[] {
  // Keep flag-like names in one argument, including dotted names in PowerShell.
  return value.startsWith('--') ? [`--environment=${value}`] : ['--environment', value]
}

export function environmentFlag(value: string): string {
  return environmentArgs(value).map(quoteCliCommandArgument).join(' ')
}

/** A runtime host is also an environment selector for commands without --host. */
export function followUpEnvironmentArgs(flags: ReadonlyMap<string, string | boolean>): string[] {
  const environment = flags.get('environment')
  if (typeof environment === 'string') {
    return environmentArgs(environment)
  }
  const host = flags.get('host')
  return typeof host === 'string' && host.startsWith('runtime:')
    ? environmentArgs(host.slice('runtime:'.length))
    : []
}

export function describeRemoteServerSelection(
  flags: ReadonlyMap<string, string | boolean>,
  env: NodeJS.ProcessEnv = process.env
): RemoteServerSelection | undefined {
  const environment = flags.get('environment')
  if (typeof environment === 'string') {
    const selector: unknown = environment
    // An explicit local route suppresses ambient ORCA_ENVIRONMENT and pairing codes.
    const flag = environmentFlag(environment)
    return isLocalEnvironmentSelector(selector) ? undefined : { label: flag, flag }
  }
  if (flags.has('pairing-code')) {
    // Never echo a pairing code into output an agent may log.
    return { label: '--pairing-code', flag: '--pairing-code <same code>' }
  }
  // Checked before --host: the CLI rewrites an ORCA_ENVIRONMENT selection into --host runtime:<id>.
  const ambientEnvironment = env.ORCA_ENVIRONMENT?.trim()
  if (ambientEnvironment) {
    return { label: `ORCA_ENVIRONMENT=${ambientEnvironment}` }
  }
  // An explicit runtime host suppresses ambient pairing codes; its id is also an --environment selector.
  const host = flags.get('host')
  if (typeof host === 'string' && host.startsWith('runtime:')) {
    const environmentId = host.slice('runtime:'.length)
    return {
      label: `--host ${host}`,
      flag: environmentFlag(environmentId)
    }
  }
  // Same precedence as RuntimeClient: an empty ORCA_PAIRING_CODE still wins and means local.
  const ambientPairing =
    env.ORCA_PAIRING_CODE !== undefined ? 'ORCA_PAIRING_CODE' : 'ORCA_REMOTE_PAIRING'
  return env[ambientPairing]?.trim() ? { label: ambientPairing } : undefined
}

/** The flag a printed follow-up command repeats, so it reaches the host this output came from. */
export function followUpServerFlag(
  flags: ReadonlyMap<string, string | boolean>
): string | undefined {
  // Why: without the local pin, an inherited ORCA_ENVIRONMENT or pairing code would send the follow-up to a paired server.
  return isLocalEnvironmentSelector(flags.get('environment'))
    ? `--environment ${LOCAL_ENVIRONMENT}`
    : describeRemoteServerSelection(flags)?.flag
}
