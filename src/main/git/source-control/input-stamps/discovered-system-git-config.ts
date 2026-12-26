import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { configFileKey, isWithinDirectory, type ConfigLocations } from './stamped-git-config-parser'

const discoveredSystemConfigFiles = new BoundedMap<string, string>({ maxEntries: 16 })

/** System config origins discovered by prior `git config --list --show-origin` reads. */
export function getDiscoveredSystemConfigFiles(): string[] {
  return Array.from(discoveredSystemConfigFiles.values())
}

export function recordDiscoveredSystemConfigFiles(
  candidates: readonly string[],
  originFiles: ReadonlySet<string>,
  conditionalIncludeTargets: ReadonlySet<string>,
  locations: Pick<ConfigLocations, 'commonDir' | 'gitDir'>
): void {
  if (process.env.GIT_CONFIG_NOSYSTEM || process.env.GIT_CONFIG_SYSTEM) {
    return
  }
  const candidateKeys = new Set(candidates.map(configFileKey))
  // Origins arrive in Git's read order (system, global, then repository), so every origin from the
  // repository's own config onward, including its unconditional includes, is repo-scoped.
  for (const originFile of originFiles) {
    if (
      isWithinDirectory(originFile, locations.commonDir) ||
      isWithinDirectory(originFile, locations.gitDir)
    ) {
      return
    }
    const originKey = configFileKey(originFile)
    if (!candidateKeys.has(originKey) && !conditionalIncludeTargets.has(originKey)) {
      discoveredSystemConfigFiles.set(originKey, originFile)
    }
  }
}
