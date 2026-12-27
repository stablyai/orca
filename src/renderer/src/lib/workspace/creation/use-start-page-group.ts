import {
  selectGroupIdBehindStartPage,
  selectStartPageGroupId,
  type CreationSurfaceState
} from '@/lib/workspace/creation/worktree-creation-surface'
import { shownStartPage } from '@/store/slices/ui/start-page-state'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'

/** Reads what the start page covers; `idle` stands in while `enabled` is false. */
export function useCreationSurface<T>(
  enabled: boolean,
  select: (state: CreationSurfaceState) => T,
  idle: T
): T {
  return useAppStoreFieldsWhen(
    enabled,
    [
      'activeView',
      'activePendingCreationId',
      'pendingWorktreeCreations',
      'startPages',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree'
    ],
    select,
    idle
  )
}

/** The tab group the start page lies over, or null when it has the main area to itself. */
export function useStartPageGroupId(): string | null {
  const open = useAppStoreKey('startPages', (pages) => shownStartPage(pages) !== undefined)
  return useCreationSurface(open, selectStartPageGroupId, null)
}

/** The group whose new tabs come to the front over the page. */
export function useGroupIdBehindStartPage(enabled: boolean): string | null {
  return useCreationSurface(enabled, selectGroupIdBehindStartPage, null)
}

/** The group's panes keep running at their size, but are out of sight and of the keyboard's reach. */
export function useCoveredByStartPage(groupId: string | undefined): boolean {
  const covered = useStartPageGroupId()
  return groupId !== undefined && covered === groupId
}
