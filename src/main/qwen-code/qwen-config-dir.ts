import { join } from 'node:path'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { resolveHomeDirOverride } from '../../shared/file-access/home-path-expansion'

type QwenEnv = Readonly<Record<string, string | undefined>>

const override = (env: QwenEnv, name: string, home: string): string | undefined =>
  resolveHomeDirOverride(readEnvironmentVariable(env, name), home)

/** Global dir of published Qwen (0.29.x), which reads only QWEN_HOME; hooks live here. */
export function qwenHomeConfigDir(env: QwenEnv, home: string): string {
  return override(env, 'QWEN_HOME', home) ?? join(home, '.qwen')
}

/** Qwen 1.0 getConfigHomeDir, which falls back to QWEN_HOME only when neither of its own vars is set. */
export function qwenTrustConfigDir(env: QwenEnv, home: string): string {
  const configDir = override(env, 'QWEN_CONFIG_DIR', home)
  if (configDir) {
    return configDir
  }
  const cliHome = override(env, 'QWEN_CLI_HOME', home)
  return cliHome ? join(cliHome, '.qwen') : qwenHomeConfigDir(env, home)
}
