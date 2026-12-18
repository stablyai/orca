import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type * as WorkspaceLayouts from '../terminal/surface/workspace-layout-stream'
import type { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'
import {
  prunePendingWorktreesForItemGone,
  watchBotsDisabledForOwnership,
  watchFallbackOwnershipRows
} from './runtime-window-ownership-bot-catalog'
import type { WindowOwnershipService } from './window-ownership'

export type OwnershipMembershipWatchDeps = {
  readonly windowOwnership: WindowOwnershipService
  readonly remoteServerLayouts: RemoteServerLayoutManager
  readonly pendingCreatedWorktrees: Map<WorkspaceIdentity, Worktree>
  readonly getOwnershipLayoutStream: () => WorkspaceLayouts.WorkspaceLayoutStream
  readonly getOwnershipWorkspaceRows: () => WorkspaceRowsProducer | null
  readonly getOwnershipPairedServerRows: () => PairedServerRowsProducer | null
  readonly prunePendingCreatedWorktreesFromScan: () => void
  readonly listResolvedWorktrees: () => Promise<unknown>
  readonly hasResolvedWorktrees: () => boolean
  readonly onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
  readonly getStore: () => RuntimeStore | null
  readonly isBotsEnabled: () => boolean
}

export function bindWindowOwnershipMembershipWatches(deps: OwnershipMembershipWatchDeps): void {
  let stopMembershipWatches: (() => void) | null = null
  deps.windowOwnership.setOnHasClaimsChanged((hasClaims) => {
    stopMembershipWatches?.()
    stopMembershipWatches = null
    if (!hasClaims) {
      deps.pendingCreatedWorktrees.clear()
      return
    }
    const workspaceRows = deps.getOwnershipWorkspaceRows()
    let unsubRows: (() => void) | undefined
    if (workspaceRows) {
      unsubRows = workspaceRows.revision.onChange(() => {
        deps.prunePendingCreatedWorktreesFromScan()
        deps.windowOwnership.scheduleMembershipReconcile()
      })
      void workspaceRows.ready()
    } else {
      unsubRows = watchFallbackOwnershipRows({
        listResolvedWorktrees: deps.listResolvedWorktrees,
        hasResolvedWorktrees: deps.hasResolvedWorktrees,
        onRefreshed: deps.prunePendingCreatedWorktreesFromScan,
        onScheduleReconcile: () => deps.windowOwnership.scheduleMembershipReconcile(),
        onClientEvent: deps.onClientEvent,
        store: deps.getStore()
      })
    }
    const pairedRows = deps.getOwnershipPairedServerRows()
    const unsubPaired = pairedRows?.revision.onChange(() => {
      deps.windowOwnership.scheduleMembershipReconcile()
    })
    const unsubGone = onOwnershipItemGone((event) => {
      prunePendingWorktreesForItemGone(deps.pendingCreatedWorktrees, event)
      deps.windowOwnership.itemGone(event)
    })
    const unsubBotsOff = watchBotsDisabledForOwnership({
      onClientEvent: deps.onClientEvent,
      isBotsEnabled: deps.isBotsEnabled,
      onBotsDisabled: () => {
        void deps.windowOwnership.dropAllBotClaims()
      }
    })
    // S5 prunes and §3.4's chip rebroadcast run after layout writes, only while windows hold claims.
    const onCommitted = (): void => deps.windowOwnership.groups.noteLayoutCommitted()
    const unsubLayout = deps.getOwnershipLayoutStream().onLayoutOperationCommitted(onCommitted)
    const unsubRemoteLayout = deps.remoteServerLayouts.onLayoutCommitted(onCommitted)
    stopMembershipWatches = () => {
      unsubRows?.()
      unsubPaired?.()
      unsubGone()
      unsubBotsOff()
      unsubLayout()
      unsubRemoteLayout()
    }
  })
}
