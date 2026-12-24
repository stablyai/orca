import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexPathObservation } from '../codex-path-observation'

function isWslAccountPath(path: string): boolean {
  const wslSource = parseWslUncPath(path)
  return !!wslSource && /\/\.local\/share\/orca\/codex-accounts(?:\/|$)/.test(wslSource.linuxPath)
}

/** Account storage stays private even when its ownership marker has been lost. */
export function matchesManagedCodexHomePath(
  configuredHome: string,
  targetHome: string,
  managedAccountsRoot: string,
  realPath: (path: string) => CodexPathObservation<string>
): boolean {
  const managedHomes = [targetHome]
  const inherited = process.env.ORCA_CODEX_HOME?.trim()
  if (inherited) {
    managedHomes.push(inherited)
  }
  const accountRoots = [
    managedAccountsRoot,
    join(homedir(), '.local', 'share', 'orca', 'codex-accounts')
  ]
  const matches = (home: string): boolean => {
    const key = normalizeRuntimePathForComparison(home)
    return (
      isWslAccountPath(home) ||
      managedHomes.some((path) => normalizeRuntimePathForComparison(resolve(path)) === key) ||
      accountRoots.some((root) => isPathInsideOrEqual(resolve(root), home))
    )
  }
  if (matches(configuredHome)) {
    return true
  }
  const source = realPath(configuredHome)
  if (source.kind !== 'present') {
    return source.kind === 'indeterminate'
  }
  // The account root itself may be a symlink, even when the configured home isn't.
  for (const paths of [managedHomes, accountRoots]) {
    for (const path of paths.slice()) {
      const resolved = realPath(path)
      if (resolved.kind === 'indeterminate') {
        return true
      }
      if (resolved.kind === 'present') {
        paths.push(resolved.value)
      }
    }
  }
  return matches(source.value)
}
