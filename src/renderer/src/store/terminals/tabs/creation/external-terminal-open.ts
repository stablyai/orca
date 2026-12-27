import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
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
  openBuiltIn: () => void
): Promise<void> {
  const state = get()
  if (
    isWebClientLocation() ||
    workspaceId === FLOATING_TERMINAL_WORKTREE_ID ||
    state.settings?.externalTerminalMode !== 'external' ||
    !state.settings.externalTerminalCommand?.trim()
  ) {
    openBuiltIn()
    return
  }
  const openExternal = window.api?.shell?.openInExternalTerminal
  const target = localWorkspaceTarget(state, workspaceId)
  if (!openExternal || !target) {
    openBuiltIn()
    return
  }

  const stillCurrent = (): boolean => {
    const current = get()
    const latest = localWorkspaceTarget(current, workspaceId)
    return (
      latest !== null &&
      latest.path === target.path &&
      latest.instance === target.instance &&
      (!groupId ||
        current.groupsByWorktree[workspaceId]?.some((group) => group.id === groupId) === true)
    )
  }
  const result = await openExternal({ workspaceId }).catch(() => null)
  if (!stillCurrent()) {
    return
  }
  if (result && !result.ok) {
    toast.error(
      translate(
        'settings.terminal.externalApp.launchFailedFallback',
        'Could not open the external terminal app. Opening a built-in terminal instead.'
      )
    )
    openBuiltIn()
    return
  }

  // A launcher may exit successfully before its app opens. Only the user can confirm the handoff.
  toast.info(
    result?.handoff === 'accepted'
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
        onClick: () => {
          if (stillCurrent()) {
            openBuiltIn()
          }
        }
      }
    }
  )
}
