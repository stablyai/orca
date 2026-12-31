import { useLayoutEffect } from 'react'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { readSidebarWorkspaceOwner } from '../../sidebar-reveal-target-state'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { selectSidebarBotsShown, selectSidebarCycleOrigin } from './sidebar-keyboard-cycle-state'
import { staysInFoldedSection } from './reveal-ancestors'
import { botsFolded } from '@/components/bots/sidebar/reveal-bot-sidebar-row'
import { botGroupWorkersFoldKey } from '#shared/bots/sidebar/bot-group-workers'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { isActiveSidebarWorkspace } from '#shared/sidebar-list/selection/active-workspace'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

// A runtime can select an SSH row. Resolve ownership on the host the row actually lists.
export function readActiveBotWorkerLines(
  entries: readonly {
    id: string
    home: { id: string }
    group?: { id: string; hostId: ExecutionHostId }
  }[]
): { foldKey: string; lineId: string }[] {
  const state = useAppStore.getState()
  const worktreeId = selectSidebarCycleOrigin(state)
  if (!worktreeId) {
    return []
  }
  const active = { worktreeId, hostId: state.activeWorkspaceExecutionHostId ?? null }
  const rows = getIndexedWorktreesById(selectWorktreesByRepo(state), worktreeId)
  const matches = rows.filter((row) => isActiveSidebarWorkspace(row, active))
  const hosts = rows.length ? matches.map((row) => row.hostId ?? null) : [active.hostId]
  return hosts.flatMap((hostId) => {
    const target = readSidebarWorkspaceOwner(worktreeId, hostId)
    if (target.section !== 'bots' || !target.worker) {
      return []
    }
    const matched = entries.find((e) => e.id === target.entryKey)
    if (!matched) {
      return []
    }
    const line = target.worker.ancestors[0] ?? target.worker
    const foldKey = matched.group
      ? botGroupWorkersFoldKey(matched.group)
      : getLineageGroupKey(folderWorkspaceKey(matched.home.id))
    return [{ foldKey, lineId: line.id }]
  })
}

function targetsBots(request: PendingSidebarWorktreeReveal): boolean {
  return (
    !request.rowKey &&
    useAppStore.getState().agentSendPopoverTargetMode?.worktreeId !== request.worktreeId &&
    readSidebarWorkspaceOwner(request.worktreeId, request.executionHostId).section === 'bots'
  )
}

export function cancelBotsReveal(request = useAppStore.getState().pendingRevealWorktree): void {
  if (request && targetsBots(request)) {
    appStoreActions.clearPendingRevealWorktreeId(request)
  }
}

// An empty Projects list has no viewport to discard the request.
export function useDropInactiveBotsReveal(): void {
  const request = useAppStoreFields(['activeView', 'pendingRevealWorktree'], (s) =>
    s.activeView === 'terminal' ? null : s.pendingRevealWorktree
  )
  useLayoutEffect(() => cancelBotsReveal(request), [request])
}

// Leave the current bot's request in the store until its lazy section can consume it.
export function isPendingBotsReveal(request: PendingSidebarWorktreeReveal): boolean {
  const state = useAppStore.getState()
  return (
    state.activeView === 'terminal' &&
    selectSidebarBotsShown(state) &&
    selectSidebarCycleOrigin(state) === request.worktreeId &&
    (!request.executionHostId ||
      !state.activeWorkspaceExecutionHostId ||
      request.executionHostId === state.activeWorkspaceExecutionHostId) &&
    targetsBots(request)
  )
}

export function handPendingRevealToBots(request: PendingSidebarWorktreeReveal): void {
  const state = useAppStore.getState()
  if (state.pendingRevealWorktree === request && isPendingBotsReveal(request)) {
    if (staysInFoldedSection(request, botsFolded(state))) {
      appStoreActions.clearPendingRevealWorktreeId(request)
      return
    }
    requestScrollToCurrentWorkspaceReveal({
      highlight: request.highlight === true,
      keepFolds: request.keepFolds
    })
    appStoreActions.clearPendingRevealWorktreeId(request)
  }
}
