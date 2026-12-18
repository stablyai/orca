import { join } from 'node:path'

/** CLIs that follow the XDG base-directory spec keep their config in `$XDG_CONFIG_HOME/<app>`,
 *  falling back to `~/.config/<app>` on every supported host. */
export function resolveXdgAppConfigDirectory(
  environment: NodeJS.ProcessEnv | Record<string, string>,
  homeDirectory: string,
  app: string
): string {
  const executionHome = process.platform === 'win32' ? environment.USERPROFILE : environment.HOME
  return join(
    environment.XDG_CONFIG_HOME?.trim() || join(executionHome || homeDirectory, '.config'),
    app
  )
}
