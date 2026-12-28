import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { detectExplicitPiAgentKindFromCommand } from '#shared/agent-launch/catalog/pi-agent-kind'
import { resolveSetupAgentSequenceLaunchCommand } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import { resolveScopedPiAgentSourceDir } from './pi-agent'

const OMP_DIRECTORY_ENV_KEYS = [
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'PI_CONFIG_DIR'
] as const

export async function inheritOmpLaunchEnvironment(
  env: Record<string, string>,
  options: {
    shellPath?: string
    isWsl?: boolean
    launchAgent?: string
    launchCommand?: string
    explicitEnv?: Record<string, string>
    reuseOmpStatus?: boolean
  }
): Promise<string | undefined> {
  if (options.isWsl) {
    const explicitEnv = options.explicitEnv ?? env
    const keys = OMP_DIRECTORY_ENV_KEYS.filter((key) => explicitEnv[key] !== undefined)
    if (keys.length > 0) {
      // WSL drops pane-provided config roots unless their names cross in WSLENV.
      for (const key of keys) {
        env[key] = key === 'PI_CONFIG_DIR' && explicitEnv[key] === '' ? '.omp' : explicitEnv[key]
      }
      addWslEnvKeys(env, keys)
    }
    // Older Windows installs exposed their existing status copy through WSLENV.
    return options.reuseOmpStatus
      ? withTimeout(piTitlebarExtensionService.existingOmpStatusExtension(), 100, undefined)
      : undefined
  }
  const command = resolveSetupAgentSequenceLaunchCommand(env, options.launchCommand)
  const agent = options.launchAgent ?? detectExplicitPiAgentKindFromCommand(command)
  const bareShell = options.launchAgent === undefined && !command?.trim()
  if (agent !== 'omp' && !bareShell) {
    return undefined
  }
  if (process.platform !== 'win32') {
    await inheritOmpDirectories(env, options.shellPath, options.explicitEnv)
  }
  if (!bareShell || !options.reuseOmpStatus) {
    return undefined
  }
  // A slow home directory must not hold up the shell for an optional extension.
  return withTimeout(
    piTitlebarExtensionService.existingOmpStatusExtension(
      resolveScopedPiAgentSourceDir(env, 'omp'),
      env.PI_CONFIG_DIR
    ),
    100,
    undefined
  )
}

async function inheritOmpDirectories(
  env: Record<string, string>,
  shellOverride?: string,
  explicitEnv?: Record<string, string>
) {
  const shellPath = shellOverride || (explicitEnv ?? env).SHELL || process.env.SHELL || '/bin/zsh'
  const shellEnv = await resolveLoginShellEnvironment({ shellOverride: shellPath })
  for (const key of OMP_DIRECTORY_ENV_KEYS) {
    // Explicit pane values take precedence over the login shell.
    const value = (explicitEnv ?? env)[key] ?? shellEnv[key] ?? process.env[key]
    if (value !== undefined) {
      // OMP maps an empty config name to .omp; spell it out before profile defaults run.
      env[key] = key === 'PI_CONFIG_DIR' && value === '' ? '.omp' : value
    }
  }
}
