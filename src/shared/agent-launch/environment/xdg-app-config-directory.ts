import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shell/launch/environment-overlay'

/** CLIs that follow the XDG base-directory spec keep their config in `$XDG_CONFIG_HOME/<app>`,
 *  falling back to `~/.config/<app>` on every supported host. */
export function resolveXdgAppConfigDirectory(
  environment: NodeJS.ProcessEnv | Record<string, string>,
  homeDirectory: string,
  app: string
): string {
  const executionHome = resolveAbsoluteDirOverride(
    readEnvironmentVariable(environment, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
    homeDirectory
  )
  const configHome = resolveAbsoluteDirOverride(
    readEnvironmentVariable(environment, 'XDG_CONFIG_HOME'),
    join(executionHome, '.config')
  )
  return join(configHome, app)
}
