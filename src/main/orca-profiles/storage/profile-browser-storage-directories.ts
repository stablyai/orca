import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getOrcaProfileBrowserPartitionSegment } from '../../../shared/orca-profiles/orca-profiles'
import { BrowserRoutePartitionBindingStore } from '../../browser/routing/partitions/browser-route-partition-binding-store'
import {
  browserRoutePartitionBindingFilePath,
  routePartitionDataRoot
} from '../../browser/routing/partitions/browser-route-partition-binding-runtime'
import { partitionDirectory } from '../../browser/routing/partitions/browser-route-partition-storage-lifecycle'

/**
 * Partition folders only this profile can own: its id is in the folder name (session partitions) or
 * in the digest a route partition is named by, which only its binding file lists. Not for the
 * default profile, whose session partitions keep their pre-profile names.
 */
export async function listOrcaProfileBrowserStorageDirectories(
  profileId: string,
  profileDirectory: string
): Promise<string[]> {
  const partitionDataRoot = routePartitionDataRoot()
  const sessionPartitionPrefix = `orca-profile-${getOrcaProfileBrowserPartitionSegment(profileId)}-`
  const partitionFolders = await readdir(partitionDataRoot).catch(() => [])
  const directories = partitionFolders
    .filter((name) => name.startsWith(sessionPartitionPrefix))
    .map((name) => join(partitionDataRoot, name))
  try {
    const bindings = new BrowserRoutePartitionBindingStore({
      filePath: browserRoutePartitionBindingFilePath(profileDirectory),
      partitionDataRoot
    }).listBindings()
    for (const partition of bindings.keys()) {
      directories.push(partitionDirectory({ partitionDataRoot }, partition))
    }
  } catch {
    // An unreadable binding file names no folder; the route partitions it listed stay on disk.
  }
  return directories
}
