import { Eye, EyeOff, X } from 'lucide-react-native'
import type { SwipeRowAction } from '../components/list/SwipeRowActions'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobilePalette } from '../theme/mobile-theme'
import type { AgentListRow } from './agent-list-rows'
import type { ThreadHandlers } from './threads/thread-row-actions'

export type AgentListRowHandlers = Readonly<{
  onOpen: (row: AgentListRow) => void
  /** `asThread`: held on Threads, whose menu puts threads aside instead of clearing them. */
  onLongPress: (row: AgentListRow, asThread?: boolean) => void
  onSetRead: (rows: readonly AgentListRow[], read: boolean) => void
  onClear: (rows: readonly AgentListRow[]) => void
  thread: ThreadHandlers
}>

export function clearSwipeAction(
  onPress: () => void,
  colors: MobilePalette,
  t: Translate
): SwipeRowAction {
  return {
    label: t('agents.swipe.clear', 'Clear'),
    accessibilityLabel: t('agents.actions.clear', 'Clear from list'),
    icon: X,
    background: colors.textMuted,
    foreground: colors.onAccent,
    onPress
  }
}

/** Right swipe flips read, left swipe clears; only what the desktop gave a verdict for. */
export function agentRowSwipeActions(
  row: AgentListRow,
  handlers: AgentListRowHandlers,
  colors: MobilePalette,
  t: Translate
): { leading?: SwipeRowAction; trailing?: SwipeRowAction } {
  const unread = row.unread === true
  return {
    leading:
      row.unread === undefined || row.offline
        ? undefined
        : {
            label: unread ? t('agents.swipe.read', 'Read') : t('agents.swipe.unread', 'Unread'),
            accessibilityLabel: unread
              ? t('agents.actions.markRead', 'Mark as read')
              : t('agents.actions.markUnread', 'Mark as unread'),
            icon: unread ? Eye : EyeOff,
            background: colors.accentBlue,
            foreground: colors.onAccent,
            onPress: () => handlers.onSetRead([row], unread)
          },
    trailing:
      row.clearable && !row.offline
        ? clearSwipeAction(() => handlers.onClear([row]), colors, t)
        : undefined
  }
}
