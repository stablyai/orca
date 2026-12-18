import { join } from 'node:path'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { resolveHomeDirOverride } from '../filesystem/home-path-expansion'

/** Global dir of published Qwen (0.29.x), which reads only QWEN_HOME; hooks live here. */
export function qwenHomeConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  platform: NodeJS.Platform = process.platform
): string {
  return (
    resolveHomeDirOverride(readEnvironmentVariable(env, 'QWEN_HOME', platform), home) ??
    join(home, '.qwen')
  )
}

/** Qwen 1.0 getConfigHomeDir, which falls back to QWEN_HOME only when neither of its own vars is set. */
export function qwenTrustConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  platform: NodeJS.Platform = process.platform
): string {
  const configDir = resolveHomeDirOverride(
    readEnvironmentVariable(env, 'QWEN_CONFIG_DIR', platform),
    home
  )
  if (configDir) {
    return configDir
  }
  const cliHome = resolveHomeDirOverride(
    readEnvironmentVariable(env, 'QWEN_CLI_HOME', platform),
    home
  )
  return cliHome ? join(cliHome, '.qwen') : qwenHomeConfigDir(env, home, platform)
}
