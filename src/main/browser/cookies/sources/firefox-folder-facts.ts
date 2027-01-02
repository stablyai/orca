import type { FirefoxDiscoveryFs, FirefoxFolderStat } from './firefox-profile-discovery'
import { firefoxPathSpelling } from './firefox-profile-labels'

/** Folders looked at together. */
export const PROBE_CONCURRENCY = 8

export function inodeKey(stat: FirefoxFolderStat | null): string | null {
  // Some virtual/network Windows filesystems report ino === 0n.
  return stat && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null
}

/** What one search learned about folders, by spelling: two paths can lead to the same profile. */
export class FirefoxFolderFacts {
  readonly realPaths = new Map<string, string>()
  readonly inodes = new Map<string, string | null>()

  constructor(private readonly fsApi: FirefoxDiscoveryFs) {}

  async inodeOf(folder: string): Promise<string | null> {
    const spelling = firefoxPathSpelling(folder)
    if (!this.inodes.has(spelling)) {
      this.inodes.set(spelling, inodeKey(await this.fsApi.statPath(folder)))
    }
    return this.inodes.get(spelling) ?? null
  }
}
