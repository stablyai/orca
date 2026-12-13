// Pure path matching for search scopes, shared by the index query and the main process.
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'

/** True for a cwd key that is one of `keys` or inside one. */
export function sessionSearchScopeMatcher(
  keys: readonly string[]
): (key: string | null) => boolean {
  const exact = new Set(keys)
  const children = new Set(keys.map(sessionSearchChildPrefix))
  return (key) => {
    if (key === null) {
      return false
    }
    if (exact.has(key)) {
      return true
    }
    // Why: ancestor-prefix lookups scale with this path's depth, not the number of scopes.
    for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
      if (children.has(key.slice(0, slash + 1))) {
        return true
      }
    }
    return false
  }
}

export function sessionSearchChildPrefix(key: string): string {
  return key.endsWith('/') ? key : `${key}/`
}

/** True when `cwd` is one of `scopePaths` or inside one, as a scoped search decides. */
export function sessionSearchScopeHolds(scopePaths: readonly string[]): (cwd: string) => boolean {
  const key = (path: string) =>
    path ? normalizeRuntimePathForComparison(path).toWellFormed() : null
  const inScope = sessionSearchScopeMatcher(scopePaths.flatMap((path) => key(path) ?? []))
  return (cwd) => inScope(key(cwd))
}
