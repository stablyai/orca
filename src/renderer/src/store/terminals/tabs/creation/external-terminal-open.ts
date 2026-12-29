import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { focusedTabSelectionKey } from '@/store/slices/tabs/focused-tab-selection-key'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import type { AppState, AppStoreGet } from '@/store/types'

function localWorkspaceTarget(state: AppState, workspaceId: string) {
  const route = resolveWorktreeOperationRoute(state, workspaceId)
  if (route?.executionHostId !== 'local' || route.runtimeEnvironmentId) {
    return null
  }
  const row = selectWorkspaceByHostTarget(
    state,
    hostWorktreeTarget({ id: workspaceId, hostId: 'local' })
  )
  return row && !row.isArchived && !row.runtimeOwnerEnvironmentId
    ? {
        path: row.taskFolderRoot || row.path,
        instance: row.instanceId ?? row.identity?.instanceId ?? row.createdAt ?? row
      }
    : null
}

export async function openTerminalWithExternalPreference(
  get: AppStoreGet,
  workspaceId: string,
  groupId: string | undefined,
  openBuiltIn: (targetGroupId: string | undefined, activate: boolean) => void
): Promise<void> {
  const state = get()
  if (
    isWebClientLocation() ||
    workspaceId === FLOATING_TERMINAL_WORKTREE_ID ||
    state.settings?.externalTerminalMode !== 'external' ||
    !state.settings.externalTerminalCommand?.trim()
  ) {
    openBuiltIn(groupId, true)
    return
  }
  const openExternal = window.api?.shell?.openInExternalTerminal
  const target = localWorkspaceTarget(state, workspaceId)
  if (!openExternal || !target) {
    openBuiltIn(groupId, true)
    return
  }

  const groups = state.groupsByWorktree[workspaceId]
  const targetGroupId =
    groupId ??
    groups?.find((group) => group.id === state.activeGroupIdByWorktree[workspaceId])?.id ??
    groups?.[0]?.id
  const selection = focusedTabSelectionKey(state, workspaceId)
  const stillCurrent = (current: AppState): boolean => {
    const latest = localWorkspaceTarget(current, workspaceId)
    const currentGroups = current.groupsByWorktree[workspaceId] ?? []
    return (
      latest !== null &&
      latest.path === target.path &&
      latest.instance === target.instance &&
      (targetGroupId === undefined
        ? currentGroups.length === 0
        : currentGroups.some((group) => group.id === targetGroupId))
    )
  }
  const openOriginalTarget = (): boolean => {
    const current = get()
    if (!stillCurrent(current)) {
      return false
    }
    const activate =
      current.activeWorktreeId === workspaceId &&
      focusedTabSelectionKey(current, workspaceId) === selection
    openBuiltIn(targetGroupId, activate)
    return true
  }
  const result = await openExternal({ workspaceId }).catch(() => null)
  if (!result?.ok) {
    const openingBuiltIn = openOriginalTarget()
    toast.error(
      openingBuiltIn
        ? translate(
            'settings.terminal.externalApp.launchFailedFallback',
            'Could not open the external terminal app. Opening a built-in terminal instead.'
          )
        : translate(
            'settings.terminal.externalApp.launchFailed',
            'Could not open the external terminal app.'
          )
    )
    return
  }
  if (!stillCurrent(get())) {
    return
  }

  // A launcher may exit successfully before its app opens. Only the user can confirm the handoff.
  toast.info(
    result.handoff === 'accepted'
      ? translate(
          'settings.terminal.externalApp.requested',
          'Sent a request to the external terminal app.'
        )
      : translate(
          'settings.terminal.externalApp.unconfirmed',
          'Could not confirm that the external terminal opened.'
        ),
    {
      id: `external-terminal:${workspaceId}`,
      action: {
        label: translate('settings.terminal.externalApp.openBuiltIn', 'Open in Orca'),
        onClick: openOriginalTarget
      }
    }
  )
}
