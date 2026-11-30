import { piTitlebarExtensionService } from '../../../pi/managed-extensions/titlebar-extension-service'
import { readSessionShellStartupEnvVarAsync } from '../../../pty/shell-startup/shell-startup-env-async'

export async function warmPtyHostEnvStartupCache(
  baseEnv: Record<string, string>,
  shellPath?: string
): Promise<void> {
  await Promise.all([
    readSessionShellStartupEnvVarAsync('XDG_CONFIG_HOME', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('PI_CODING_AGENT_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('OMP_CODING_AGENT_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('OPENCODE_CONFIG_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('MIMOCODE_CONFIG_DIR', baseEnv, shellPath),
    piTitlebarExtensionService.warmDefaultAgentDirsAsync(baseEnv.PI_CONFIG_DIR)
  ])
}
