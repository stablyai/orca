import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'

export function resolveCustomCodexHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): string | undefined {
  // An explicit clear takes precedence over differently cased Windows aliases.
  const read = (key: string) =>
    (Object.hasOwn(env, key) ? env[key] : readEnvironmentVariable(env, key, platform))?.trim()
  const configured = read('CODEX_HOME')
  if (!configured) {
    return undefined
  }
  const path = resolve(expandLeadingHomePath(configured, home))
  const matches = (other: string): boolean =>
    platform === 'win32' ? path.toLowerCase() === other.toLowerCase() : path === other
  // A nested Orca can inherit a managed account's CODEX_HOME from its parent terminal.
  const managed = read('ORCA_CODEX_HOME')
  if (managed && matches(resolve(expandLeadingHomePath(managed, home)))) {
    return undefined
  }
  return matches(join(home, '.codex')) ? undefined : path
}
