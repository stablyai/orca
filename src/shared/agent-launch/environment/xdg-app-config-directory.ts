import { join, posix } from 'node:path'
import { readEnvironmentVariable } from '../../shell/launch/environment-overlay'

/** CLIs that follow the XDG base-directory spec keep their config in `$XDG_CONFIG_HOME/<app>`,
 *  falling back to `~/.config/<app>` on every supported host. */
export function resolveXdgAppConfigDirectory(
  environment: NodeJS.ProcessEnv | Record<string, string>,
  homeDirectory: string,
  app: string
): string {
  const executionHome = readEnvironmentVariable(
    environment,
    process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  )
  return join(
    readEnvironmentVariable(environment, 'XDG_CONFIG_HOME')?.trim() ||
      join(executionHome || homeDirectory, '.config'),
    app
  )
}

export function polytokenConfigDirectory(environment: NodeJS.ProcessEnv, home: string): string {
  const override = environment.POLYTOKEN_CONFIG_PATH
  if (override?.startsWith('/')) {
    return override
  }
  const xdg = environment.XDG_CONFIG_HOME
  return posix.join(xdg?.startsWith('/') ? xdg : posix.join(home, '.config'), 'polytoken')
}
