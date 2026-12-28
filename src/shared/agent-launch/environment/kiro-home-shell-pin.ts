import { resolveKiroHomeDir } from './kiro-home'

/** Survives user startup files; wrappers copy it back onto KIRO_HOME after those files run. */
export const ORCA_KIRO_HOME_ENV = 'ORCA_KIRO_HOME'

/** Pin the Kiro home a new chat launches with, so an interactive shell cannot replace it. */
export function pinKiroHomeForShellStartup(
  env: Record<string, string>,
  options: { isWsl?: boolean } = {}
): void {
  if (options.isWsl) {
    const guestHome = env.KIRO_HOME?.trim()
    if (guestHome?.startsWith('/')) {
      env.KIRO_HOME = guestHome
      env[ORCA_KIRO_HOME_ENV] = guestHome
      return
    }
    delete env[ORCA_KIRO_HOME_ENV]
    return
  }
  const home = resolveKiroHomeDir(env)
  env.KIRO_HOME = home
  env[ORCA_KIRO_HOME_ENV] = home
}
