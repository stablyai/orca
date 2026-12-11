import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'

type BrowserExtensionRouteProfile = Readonly<{
  profile: BrowserSessionProfile
  sourceProfileId: string
}>

const ROUTE_PROFILE_PREFIX = 'route-'
const routeProfilesById = new Map<string, BrowserExtensionRouteProfile>()

/** Stable across restarts, so the instance keeps its saved state with its partition's storage. */
export function browserExtensionRouteProfileId(partition: string): string {
  if (!isBrowserRoutePartition(partition)) {
    throw new Error('browser_extension_route_partition_invalid')
  }
  return `${ROUTE_PROFILE_PREFIX}${partition.slice(partition.lastIndexOf('-') + 1)}`
}

export function linkBrowserExtensionRouteProfile(
  partition: string,
  source: BrowserSessionProfile
): string {
  const id = browserExtensionRouteProfileId(partition)
  routeProfilesById.set(id, {
    profile: { ...source, id, partition, source: null },
    sourceProfileId: source.id
  })
  return id
}

export function browserExtensionRouteSessionProfile(
  profileId: string
): BrowserSessionProfile | null {
  return routeProfilesById.get(profileId)?.profile ?? null
}

/** The local profile whose enabled list and pins apply; itself for a local profile. */
export function browserExtensionSourceProfileId(profileId: string): string {
  return routeProfilesById.get(profileId)?.sourceProfileId ?? profileId
}

export function deleteBrowserExtensionRouteProfile(profileId: string): void {
  routeProfilesById.delete(profileId)
}

export function listBrowserExtensionRouteProfileIds(): string[] {
  return [...routeProfilesById.keys()]
}

export function routeExtensionProfileIdsOf(sourceProfileId: string): string[] {
  return [...routeProfilesById]
    .filter(([, route]) => route.sourceProfileId === sourceProfileId)
    .map(([profileId]) => profileId)
}
