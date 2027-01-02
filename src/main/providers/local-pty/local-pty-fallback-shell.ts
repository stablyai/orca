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
  let beforeWrapper = preLaunchEnv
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
    Object.assign(env, wrapperEnv)
    return ready?.args ?? ['-l']
  }
}
