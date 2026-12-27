import { realpath } from 'node:fs/promises'
import {
  foldDarwinPrivateTmp,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { wslDistroKey } from '../../../workspaces/catalog/project-realpath-identity'

/** Comparison key for a path a selector names: the runtime key with macOS `/private/tmp` folded to
 *  its `/tmp` alias, the same fold worktree removal already applies (#59790). */
export function selectorPathComparisonKey(
  path: string,
  platform: NodeJS.Platform = process.platform
): string {
  return foldDarwinPrivateTmp(normalizeRuntimePathForComparison(path), platform)
}

export function selectorPathsEqual(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return selectorPathComparisonKey(left, platform) === selectorPathComparisonKey(right, platform)
}

/** Exact-match equality scoped to the row's host: only a row this machine owns earns the darwin
 *  fold. On the host that owns it, a remote row's two fold spellings can be distinct directories,
 *  so its comparison stays lexical — the fold never rewrites another machine's path identity. */
export function selectorRowPathEquals(
  rowPath: string,
  selectorPath: string,
  rowIsLocal: boolean,
  platform: NodeJS.Platform = process.platform
): boolean {
  return rowIsLocal
    ? selectorPathsEqual(rowPath, selectorPath, platform)
    : normalizeRuntimePathForComparison(rowPath) === normalizeRuntimePathForComparison(selectorPath)
}

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/** Rows on this machine whose symlink-resolved path is the selector's, the fallback a path selector
 *  takes when no row's comparison key matches exactly. Rows on other hosts compare as written and
 *  never match here; several rows sharing one real path all return, so selector ambiguity still
 *  refuses. Relative selector paths stay lexical: realpath would read them against the cwd. */
export async function rowsAtSelectorRealPath<T>(
  rows: readonly T[],
  selectorPath: string,
  rowPath: (row: T) => string,
  isLocalRow: (row: T) => boolean,
  platform: NodeJS.Platform = process.platform
): Promise<T[]> {
  if (rows.length === 0 || !isRuntimePathAbsolute(selectorPath)) {
    return []
  }
  // Nothing eligible can match: never touch the filesystem for a lookup with no local target,
  // exactly as registration returns before its first realpath on an empty project list.
  const localRows = rows.filter(isLocalRow)
  if (localRows.length === 0) {
    return []
  }
  // Why: resolving a UNC path boots its distro. No local row lives in the selector's distro, so
  // the probe cannot produce a match — skip it instead of waking a distro nobody asked to start.
  const selectorDistro = wslDistroKey(selectorPath)
  if (
    selectorDistro !== null &&
    !localRows.some((row) => wslDistroKey(rowPath(row)) === selectorDistro)
  ) {
    return []
  }
  // A path that no longer exists keeps its lexical spelling, as the caller-cwd comparison does.
  const selectorReal = (await realpathOrNull(selectorPath)) ?? selectorPath
  const target = selectorPathComparisonKey(selectorReal, platform)
  const targetDistro = wslDistroKey(selectorReal)
  const kept = await Promise.all(
    localRows.map(async (row) => {
      const path = rowPath(row)
      // Why: touching a WSL path (UNC or a mapped drive) boots its distro. A path inside another
      // distro can never share a real path with this selector's, so skip it instead of waking a
      // distro the user never asked to start.
      const rowDistro = wslDistroKey(path)
      if (rowDistro !== null && rowDistro !== targetDistro) {
        return false
      }
      const real = (await realpathOrNull(path)) ?? path
      return selectorPathComparisonKey(real, platform) === target
    })
  )
  return localRows.filter((_, index) => kept[index])
}
