import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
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
  // Only the distros the paths name are read past a stop: another's stop must not delay them.
  const named = new Set(
    paths.flatMap((candidate) => parseWslUncPath(candidate)?.distro.toLowerCase() ?? [])
  )
  const runningDistros =
    named.size > 0
      ? await settleListedRunningWslDistros(
          (await listRunningWslDistrosAsync(options)).filter((distro) =>
            named.has(distro.toLowerCase())
          )
        )
      : []
  return filterPathsToWslDistros(paths, runningDistros)
}
