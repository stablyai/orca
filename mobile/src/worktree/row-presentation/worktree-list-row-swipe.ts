import { Eye, EyeOff, Pin, PinOff } from 'lucide-react-native'
import type { SwipeRowAction } from '../../components/list/SwipeRowActions'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobilePalette } from '../../theme/mobile-theme'
import type { Worktree } from '../workspace-list/workspace-list-types'

/** Swipe actions for a workspace row: read state on the right, pin on the left. */
export function worktreeListRowSwipe(input: {
  item: Worktree
  pinned: boolean
  onToggleRead?: (item: Worktree) => void
  onTogglePin?: (item: Worktree) => void
  t: Translate
  colors: MobilePalette
}): { leading?: SwipeRowAction; trailing?: SwipeRowAction } {
  const { item, pinned, onToggleRead, onTogglePin, t, colors } = input
  return {
    leading: onToggleRead
      ? {
          label: item.unread ? t('agents.swipe.read', 'Read') : t('agents.swipe.unread', 'Unread'),
          accessibilityLabel: item.unread
            ? t('hostScreen.hostScreenOverlays.markRead', 'Mark as read')
            : t('hostScreen.hostScreenOverlays.markUnread', 'Mark as unread'),
          icon: item.unread ? Eye : EyeOff,
          background: colors.accentBlue,
          foreground: colors.onAccent,
          onPress: () => onToggleRead(item)
        }
      : undefined,
    trailing: onTogglePin
      ? {
          label: pinned
            ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
            : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
          accessibilityLabel: pinned
            ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
            : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
          icon: pinned ? PinOff : Pin,
          background: colors.textMuted,
          foreground: colors.onAccent,
          onPress: () => onTogglePin(item)
        }
      : undefined
  }
}
