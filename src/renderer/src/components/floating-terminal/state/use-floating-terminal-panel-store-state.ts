import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { appStoreActions } from '@/store/actions'

export function useFloatingTerminalPanelStoreState() {
  const floatingTerminalCwd = useAppStore((state) => state.settings?.floatingTerminalCwd ?? '')
  // The host-resolved floating directory; the geometry hook keeps it fresh.
  const cwd = useAppStore((state) => state.floatingWorkspacePath)
  const setFloatingWorkspacePath = appStoreActions.setFloatingWorkspacePath
  const managedBrowserCreationEnabled = useAppStoreWithHostStatuses(
    (state, statuses) =>
      getClientCreationActionPolicy(state, FLOATING_TERMINAL_WORKTREE_ID, statuses)[
        'managed-browser'
      ].state === 'enabled'
  )

  return {
    floatingTerminalCwd,
    cwd,
    setFloatingWorkspacePath,
    managedBrowserCreationEnabled
  }
}

export type FloatingTerminalPanelStoreState = ReturnType<typeof useFloatingTerminalPanelStoreState>
