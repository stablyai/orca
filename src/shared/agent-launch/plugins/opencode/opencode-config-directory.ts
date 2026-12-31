import { homedir } from 'node:os'
import { resolveXdgAppConfigDirectory } from '../../environment/xdg-app-config-directory'

/** OpenCode's Global.config follows XDG_CONFIG_HOME on every supported host; forks such as Kilo
 *  keep the layout under their own `app` name. */
export function resolveOpenCodeConfigDirectory(
  environment: NodeJS.ProcessEnv | Record<string, string> = process.env,
  homeDirectory = homedir(),
  app = 'opencode'
): string {
  return resolveXdgAppConfigDirectory(environment, homeDirectory, app)
}
