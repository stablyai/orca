import type { ReactNode } from 'react'
import { ArrowUpDown, Pin, PinOff, Users, X } from 'lucide-react-native'
import { MobileBotFaceIcon } from '../components/icons/MobileBotFaceIcon'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import type { useMobileTranslation } from '../i18n/use-mobile-translation'

type Translate = ReturnType<typeof useMobileTranslation>

// Each choice opens another sheet or alert, so it runs once this menu's native modal has unmounted.

/** Whether a host's Bots "+" offers New group, on Home and on the computer's page alike. `botCount` is the
 *  host's whole roster, not the search-filtered rows: search never changes who can join. */
export function canCreateBotGroup(host: { takesGroups: boolean; botCount: number }): boolean {
  // A group needs two bots to talk to each other.
  return host.takesGroups && host.botCount >= 2
}

/** The Bots "+" menu, as the desktop's: New bot, and New group where `canCreateBotGroup` (hidden, not dimmed). */
export function botCreateMenuActions(input: {
  t: Translate
  onNewBot: () => void
  onNewGroup: (() => void) | null
  /** Only while the computer sorts its bots Manual, as the desktop drags only then. */
  onReorder: (() => void) | null
}): ActionSheetAction[] {
  const { t } = input
  return [
    {
      label: t('bots.section.newBot', 'New bot'),
      icon: MobileBotFaceIcon,
      closeBeforePress: true,
      onPress: input.onNewBot
    },
    ...(input.onNewGroup
      ? [
          {
            label: t('bots.groups.newGroup', 'New group'),
            icon: Users,
            closeBeforePress: true,
            onPress: input.onNewGroup
          }
        ]
      : []),
    ...(input.onReorder
      ? [
          {
            label: t('bots.section.reorder', 'Reorder…'),
            icon: ArrowUpDown,
            closeBeforePress: true,
            onPress: input.onReorder
          }
        ]
      : [])
  ]
}

/** Pin or Unpin a bot's or group's row: pinned rows lead the Bots list whatever its sort. */
export function botPinMenuAction(input: {
  t: Translate
  pinned: boolean
  onPress: () => void
}): ActionSheetAction {
  return {
    label: input.pinned ? input.t('bots.row.unpin', 'Unpin') : input.t('bots.row.pin', 'Pin'),
    icon: input.pinned ? PinOff : Pin,
    closeBeforePress: true,
    onPress: input.onPress
  }
}

/** A group row's long-press menu, as the desktop's row menu; in the room, New thread leads it as on
 *  the desktop's + menu. */
export function botGroupMenuActions(input: {
  t: Translate
  newThread?: { renderIcon: () => ReactNode; disabled: boolean; onPress: () => void }
  closeThread?: () => void
  /** The list row's menu only: the room has no list to lead. */
  pin?: { pinned: boolean; onPress: () => void } | null
  onManageMembers: () => void
  onDelete: (() => void) | null
}): ActionSheetAction[] {
  const { t, newThread, closeThread, pin, onDelete } = input
  return [
    ...(newThread
      ? [
          {
            label: t('bots.groups.newThreadTab', 'New thread'),
            status: t('bots.groups.newThreadHint', 'starts fresh'),
            ...newThread
          }
        ]
      : []),
    ...(closeThread
      ? [
          {
            label: t('bots.groups.closeThread', 'Close thread'),
            icon: X,
            onPress: closeThread
          }
        ]
      : []),
    ...(pin ? [botPinMenuAction({ t, ...pin })] : []),
    {
      label: t('bots.groups.manageMembersMenu', 'Manage members…'),
      closeBeforePress: true,
      onPress: input.onManageMembers
    },
    ...(onDelete
      ? [
          {
            label: t('bots.groups.deleteGroupMenu', 'Delete group…'),
            destructive: true,
            closeBeforePress: true,
            onPress: onDelete
          }
        ]
      : [])
  ]
}
