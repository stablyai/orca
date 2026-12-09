import { isWslUncPath, parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { listRunningWslDistrosAsync } from '../discovery/distro-catalog'
import { settleListedRunningWslDistros } from '../discovery/wsl-settled-running-distros'

export function filterPathsToWslDistros(
  paths: readonly string[],
  distros: readonly string[]
): string[] {
  const allowed = new Set(distros.map((distro) => distro.toLowerCase()))
  return paths.filter((candidate) => {
    const parsed = parseWslUncPath(candidate)
    return !parsed || allowed.has(parsed.distro.toLowerCase())
  })
}

export async function filterPathsToRunningWslDistrosAsync(
  paths: readonly string[],
  options?: { requireConfirmed?: boolean }
): Promise<string[]> {
  if (process.platform !== 'win32') {
    return [...paths]
  }
  // A distro a link just died in may still be listed while it stops: a touch would boot it again.
  const runningDistros = paths.some(isWslUncPath)
    ? await settleListedRunningWslDistros(await listRunningWslDistrosAsync(options))
    : []
  return filterPathsToWslDistros(paths, runningDistros)
}
