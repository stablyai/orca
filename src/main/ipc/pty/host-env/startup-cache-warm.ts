import { warmSessionShellStartupEnvVarsAsync } from '../../../pty/shell-startup/shell-startup-env-async'

const SESSION_ENV_VARS = [
  'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'XDG_CONFIG_HOME'
] as const

export async function warmPtyHostEnvStartupCache(
  baseEnv: Record<string, string>,
  shellPath?: string
): Promise<void> {
  const defaultShell = baseEnv.SHELL ?? process.env.SHELL
  if (shellPath && shellPath !== defaultShell) {
    await Promise.all([
      warmSessionShellStartupEnvVarsAsync(SESSION_ENV_VARS, baseEnv),
      warmSessionShellStartupEnvVarsAsync(['XDG_CONFIG_HOME'], baseEnv, shellPath)
    ])
    return
  }
  await warmSessionShellStartupEnvVarsAsync(SESSION_ENV_VARS, baseEnv, shellPath)
}
