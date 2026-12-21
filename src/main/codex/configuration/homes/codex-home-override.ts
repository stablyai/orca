import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'

export function resolveCustomCodexHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): string | undefined {
  const configured = env.CODEX_HOME?.trim()
  if (!configured) {
    return undefined
  }
  const path = resolve(expandLeadingHomePath(configured, home))
  const matches = (other: string): boolean =>
    platform === 'win32' ? path.toLowerCase() === other.toLowerCase() : path === other
  // A nested Orca can inherit a managed account's CODEX_HOME from its parent terminal.
  const managed = env.ORCA_CODEX_HOME?.trim()
  if (managed && matches(resolve(expandLeadingHomePath(managed, home)))) {
    return undefined
  }
  return matches(join(home, '.codex')) ? undefined : path
}
