import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import type { RuntimeParts } from '../parts/runtime-part-list'
import { reconcileServerProjects } from './server-project-rows'
import {
  watchBotsDisabledForOwnership,
  watchFallbackOwnershipRows,
  type CatalogBotGroupRef
} from './runtime-window-ownership-bot-catalog'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import { WindowMembershipScan } from './runtime-window-ownership-catalog-rows'

type OwnershipParts = Pick<
  RuntimeParts,
  | 'window'
  | 'host'
  | 'records'
  | 'catalog'
  | 'events'
  | 'bots'
  | 'layout'
  | 'sidebar'
  | 'workspaceCreation'
  | 'registry'
>

/** Gives window ownership the layouts and the catalog it decides from, and keeps its claims true to both. */
export function connectWindowOwnership(
  parts: OwnershipParts,
  getLocalBotGroups: () => readonly CatalogBotGroupRef[]
): void {
  const { window, host, records, catalog, bots, layout, sidebar, workspaceCreation } = parts
  const { windowOwnership } = window
  const { remoteServerLayouts, workspaceLayoutStream } = layout

  remoteServerLayouts.partitions.onExclusionChanged((hostId) =>
    workspaceLayoutStream.invalidatePartitionExclusion(hostId)
  )
  windowOwnership.groups.resolveLayoutWorkspace = (key) => catalog.resolveWorkspaceIdentity(key)
  const membershipScan = new WindowMembershipScan()
  windowOwnership.setPorts({
    layout: {
      publishOwnerChange: (workspaces) => {
        workspaceLayoutStream.publishOwnerChange(workspaces)
        remoteServerLayouts.publishOwnerChange(workspaces)
      },
      reportedEditorFiles: (key, id) =>
        window.graphAuthority.publishers.views.editorFilesForWindow(key, id),
      isOutdatedHost: remoteServerLayouts.isOutdatedHost,
      ...layout.splitWorkspaces.layoutPort()
    },
    catalog: createRuntimeWindowOwnershipCatalog({
      membershipScan,
      getStore: () => host.store,
      getWorkspaceRows: () => sidebar.workspaceRows,
      getPairedServerRows: () => sidebar.ownershipRows,
      getRuntimeEnvironmentName: window.environmentTitleNames.get,
      getRemoteServerLayouts: () => remoteServerLayouts,
      getCachedResolvedWorktrees: () => catalog.resolvedWorktrees.peek()?.worktrees,
      hasCurrentResolvedWorktrees: () => catalog.worktreeCatalog.isCurrent(),
      refreshResolvedWorktrees: () => catalog.listResolvedWorktrees(),
      getPendingCreatedWorktrees: () => workspaceCreation.pendingCreatedWorktrees,
      getOwnInstallationId: () => host.ownStoreInstallationId,
      areBotsEnabled: () => bots.records.enabled(),
      getPairedBotRosters: () => bots.pairedBotRosters.lastRead(),
      getLocalBotGroups
    })
  })
  for (const pty of records.ptysById.values()) {
    parts.registry.onPtyWorkspaceAssigned(pty)
  }

  let stopWatching: (() => void) | null = null
  windowOwnership.setOnHasClaimsChanged((hasClaims) => {
    stopWatching?.()
    stopWatching = null
    if (hasClaims) {
      stopWatching = watchClaimedMembership(parts, membershipScan)
    } else {
      membershipScan.clear()
      workspaceCreation.clearPendingCreatedWorktrees()
    }
  })
}

/** Runs only while windows hold claims: what is claimed follows the workspaces, servers and bots that exist. */
function watchClaimedMembership(
  { window, host, catalog, events, bots, layout, sidebar, workspaceCreation }: OwnershipParts,
  membershipScan: WindowMembershipScan
): () => void {
  const { windowOwnership } = window
  const { workspaceRows, ownershipRows } = sidebar
  const { resolvedWorktrees } = catalog
  const reconcile = (): void => windowOwnership.scheduleMembershipReconcile()

  let stopRows: () => void
  if (workspaceRows) {
    stopRows = workspaceRows.revision.onChange(() => {
      workspaceCreation.prunePendingCreatedWorktreesFromScan()
      reconcile()
    })
    void workspaceRows.ready()
  } else {
    // A scan can finish and be invalidated again before the queued reconcile sees it.
    resolvedWorktrees.onInvalidate = (rows) => membershipScan.read(rows)
    stopRows = watchFallbackOwnershipRows({
      listResolvedWorktrees: () => catalog.listResolvedWorktrees(),
      hasCurrentResolvedWorktrees: () => catalog.worktreeCatalog.isCurrent(),
      onRefreshed: () => workspaceCreation.prunePendingCreatedWorktreesFromScan(),
      onScheduleReconcile: reconcile,
      onClientEvent: (listener, options) => events.clientEvents.on(listener, options),
      store: host.store
    })
  }
  // A paired project can open before or without the sidebar feed that loads our identity.
  let localId: Promise<void> | undefined
  const stopServers = ownershipRows.revision.onChange(() => {
    localId ??= host.readStoreInstallationId().then((id) => host.setOwnStoreInstallationId(id))
    reconcile()
  })
  const stopItemGone = onOwnershipItemGone((event) => {
    if (!workspaceRows) {
      membershipScan.remove(event, resolvedWorktrees.peek()?.worktrees, host.store)
    }
    workspaceCreation.forgetPendingCreatedWorktree(event)
    windowOwnership.itemGone(event)
  })
  const stopBotsOff = watchBotsDisabledForOwnership({
    onClientEvent: (listener, options) => events.clientEvents.on(listener, options),
    isBotsEnabled: () => bots.records.enabled(),
    onBotsDisabled: () => void windowOwnership.dropAllBotClaims()
  })
  const onCommitted = (): void => windowOwnership.groups.noteLayoutCommitted()
  const stopLayouts = layout.workspaceLayoutStream.onLayoutOperationCommitted(onCommitted)
  const stopServerLayouts = layout.remoteServerLayouts.onLayoutCommitted((environmentId) => {
    onCommitted()
    reconcileServerProjects(windowOwnership, environmentId)
  })
  return () => {
    resolvedWorktrees.onInvalidate = undefined
    stopRows()
    stopServers()
    stopItemGone()
    stopBotsOff()
    stopLayouts()
    stopServerLayouts()
  }
}
