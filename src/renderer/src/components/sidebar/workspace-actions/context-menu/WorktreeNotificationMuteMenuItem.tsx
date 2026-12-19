import { BellMinus, BellRing } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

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
