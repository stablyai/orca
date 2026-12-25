import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import { hiddenSidebarArchive } from '../../../../../../shared/sidebar-list/selection/sidebar-archive'

export function useHiddenSidebarArchive(
  scope?: ProjectWindowScope
): ReadonlySet<string> | undefined {
  return useAppStoreFields(['sidebarArchivedWorkspaceKeys', 'showArchivedWorkspaces'], (state) =>
    hiddenSidebarArchive(state, scope)
  )
}
