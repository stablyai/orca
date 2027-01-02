import { restoreCodexShellFunctionBinary } from '#shared/agent-launch/startup/codex-shell-function-launch'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { CODEX_SHELL_FUNCTION_BINARY_ENV } from '#shared/shell/launch/agents/codex-shell-function'
import { shellWrapsCodexLaunch } from '../../pty/host-env/remote-viewer-clipboard-env'
import type { ShellSpawnParams } from './local-pty-executable-spawn'

export const UNIX_SHELL_FALLBACKS = ['/bin/zsh', '/bin/bash', '/bin/sh'] as const

/**
 * Hands the launch environment on from a shell that didn't start to each one tried next, and returns
 * that shell's args. What the earlier shell's wrapper set is undone first, so it can't leak.
 */
export function createFallbackShellPreparation({
  env,
  preLaunchEnv = {},
  getShellReadyConfig,
  onBeforeFallbackSpawn
}: Pick<
  ShellSpawnParams,
  'env' | 'preLaunchEnv' | 'getShellReadyConfig' | 'onBeforeFallbackSpawn'
>): (fallback: string) => string[] {
  let beforeWrapper: Record<string, string | undefined> = { ...preLaunchEnv }
  return (fallback) => {
    const ready = getShellReadyConfig?.(fallback)
    env.SHELL = fallback
    onBeforeFallbackSpawn?.(env, fallback)
    for (const [key, value] of Object.entries(beforeWrapper)) {
      if (value === undefined) {
        delete env[key]
      } else {
        env[key] = value
      }
    }
    const wrapperEnv = ready?.env ?? {}
    beforeWrapper = Object.fromEntries(Object.keys(wrapperEnv).map((key) => [key, env[key]]))
    // An unwrapped fallback (e.g. /bin/sh) has no Codex helper; drop the one-shot target and restore sequenced lines.
    const codexBinary = env[CODEX_SHELL_FUNCTION_BINARY_ENV]
    if (!shellWrapsCodexLaunch(fallback) && codexBinary) {
      beforeWrapper[CODEX_SHELL_FUNCTION_BINARY_ENV] = codexBinary
      delete env[CODEX_SHELL_FUNCTION_BINARY_ENV]
      const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
      if (sequenced) {
        beforeWrapper[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = sequenced
        env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = restoreCodexShellFunctionBinary(
          sequenced,
          codexBinary,
          'posix'
        )
      }
    }
    Object.assign(env, wrapperEnv)
    return ready?.args ?? ['-l']
  }
}
