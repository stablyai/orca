import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import type { WorkspaceCreation } from '../../../../../../shared/sidebar-list/feed-facts/workspace-creations'
import type { SidebarFeedDomains } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-domains'

/** Combine main’s shared creations with window-only preflight/server work and exclude locally completed requests. */
export function withWindowCreations(
  domains: SidebarFeedDomains,
  pendingCreationKeys: readonly PendingCreationRef[],
  endedCreationIds: ReadonlySet<string>,
  hiddenCreationKeys: readonly PendingCreationRef[] = []
): SidebarFeedDomains {
  let creations: Map<string, WorkspaceCreation> | null = null
  for (const creationId of endedCreationIds) {
    if (domains.creations.has(creationId)) {
      creations ??= new Map(domains.creations)
      creations.delete(creationId)
    }
  }
  for (const { creationId } of hiddenCreationKeys) {
    if (domains.creations.has(creationId)) {
      creations ??= new Map(domains.creations)
      creations.delete(creationId)
    }
  }
  for (const { creationId, repoId, hostId } of pendingCreationKeys) {
    const shared = domains.creations.get(creationId)
    if (
      !shared ||
      (hostId && !shared.hostId && shared.repoId === repoId && !endedCreationIds.has(creationId))
    ) {
      creations ??= new Map(domains.creations)
      creations.set(creationId, { ...shared, repoId, hostId })
    }
  }
  return creations ? { ...domains, creations } : domains
}
