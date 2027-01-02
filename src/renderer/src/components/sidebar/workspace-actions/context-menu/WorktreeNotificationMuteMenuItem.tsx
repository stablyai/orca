import { useMemo } from 'react'
import { BellMinus, BellRing } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { getFolderWorkspaceChildWorktrees } from '#shared/folder-workspace-child-worktrees'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'

/** Context-menu toggle for the per-worktree notification mute. Mounted only
 *  while the menu is open, so the store subscription never runs per closed card. */
export function WorktreeNotificationMuteMenuItem({
  worktreeId,
  disabled
}: {
  worktreeId: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const notificationsMuted = useAppStoreKey(
    'notificationsMutedByWorktree',
    (notificationsMutedByWorktree) => notificationsMutedByWorktree?.[worktreeId] === true
  )
  const toggleWorktreeNotificationsMuted = appStoreActions.toggleWorktreeNotificationsMuted
  return (
    <DropdownMenuItem
      onSelect={() => toggleWorktreeNotificationsMuted(worktreeId)}
      disabled={disabled}
    >
      {/* Why: Mark Read already uses BellOff right above; BellMinus keeps the two rows distinct. */}
      {notificationsMuted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
      {notificationsMuted
        ? t(
            'auto.components.sidebar.WorktreeContextMenu.unmuteNotifications',
            'Unmute Notifications'
          )
        : t('auto.components.sidebar.WorktreeContextMenu.muteNotifications', 'Mute Notifications')}
    </DropdownMenuItem>
  )
}

/** Mutes the workspaces the sidebar nests under this one, at every level; once all are muted, unmutes them. */
export function ChildWorkspacesNotificationMuteMenuItem({
  worktree,
  childrenByParentIdentity,
  disabled
}: {
  worktree: Worktree
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const mutedById = useAppStoreKey('notificationsMutedByWorktree', (muted) => muted)
  const childIds = useMemo(() => {
    const { childWorktrees, lineageChildrenByParentIdentity } = getFolderWorkspaceChildWorktrees(
      getWorktreeHostIdentity(worktree),
      childrenByParentIdentity
    )
    const children = [childWorktrees, ...lineageChildrenByParentIdentity.values()].flat()
    // Why: the mute is stored by bare id, which workspaces on two machines can share; toggling it twice undoes it.
    const ids = new Set(children.map((child) => child.id))
    ids.delete(worktree.id)
    return [...ids]
  }, [worktree, childrenByParentIdentity])
  if (childIds.length === 0) {
    return null
  }
  const unmutedIds = childIds.filter((id) => mutedById?.[id] !== true)
  const allMuted = unmutedIds.length === 0
  const targetIds = allMuted ? childIds : unmutedIds
  const count = targetIds.length
  return (
    <DropdownMenuItem
      onSelect={() =>
        targetIds.forEach((id) => appStoreActions.toggleWorktreeNotificationsMuted(id))
      }
      disabled={disabled}
    >
      {allMuted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
      {allMuted
        ? t(
            'auto.components.sidebar.WorktreeContextMenu.unmuteChildWorkspaces',
            'Unmute {{count}} Child Workspaces',
            { count, defaultValue_one: 'Unmute {{count}} Child Workspace' }
          )
        : t(
            'auto.components.sidebar.WorktreeContextMenu.muteChildWorkspaces',
            'Mute {{count}} Child Workspaces',
            { count, defaultValue_one: 'Mute {{count}} Child Workspace' }
          )}
    </DropdownMenuItem>
  )
}
