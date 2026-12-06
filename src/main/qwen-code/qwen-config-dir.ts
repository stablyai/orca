import { join } from 'node:path'
import { agentHomeDirIn } from '../../shared/app-profiles/app-profile-homes'
import { resolveHomeDirOverride } from '../filesystem/home-path-expansion'

/** Global dir of published Qwen (0.29.x), which reads only QWEN_HOME; hooks live here. */
export function qwenHomeConfigDir(env: Record<string, string | undefined>, home: string): string {
  return resolveHomeDirOverride(env.QWEN_HOME, home) ?? agentHomeDirIn(home, 'QWEN_HOME', '.qwen')
}

/** Qwen 1.0 getConfigHomeDir, which falls back to QWEN_HOME only when neither of its own vars is set. */
export function qwenTrustConfigDir(env: Record<string, string | undefined>, home: string): string {
  const configDir = resolveHomeDirOverride(env.QWEN_CONFIG_DIR, home)
  if (configDir) {
    return configDir
  }
  const cliHome = resolveHomeDirOverride(env.QWEN_CLI_HOME, home)
  return cliHome ? join(cliHome, '.qwen') : qwenHomeConfigDir(env, home)
}
