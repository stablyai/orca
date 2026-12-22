import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import {
  claimCreatedBotGroupInCurrentWindow,
  claimCreatedBotInCurrentWindow
} from '@/lib/workspace/ownership/claim-created-in-window'
import { isBotWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorText } from './bot-presentation'

/** Opens a group just made. It exists now, so a failed open is a toast with Retry: pressing
 *  Create again would make a second group. */
export function openCreatedBotGroup(group: BotGroup): void {
  const open = async (): Promise<void> => {
    if (isBotWindow()) {
      const claimed = await claimCreatedBotGroupInCurrentWindow(group)
      if (!claimed) {
        throw new Error(
          translate('bots.groups.claimWindowFailed', 'Could not add this group to this window.')
        )
      }
    }
    const opened = await openBotGroup(group)
    if (opened !== null && !isBotWindow()) {
      const { collapsedGroups, toggleCollapsedGroup } = useAppStore.getState()
      if (collapsedGroups.has(BOT_GROUPS_GROUP_KEY)) {
        toggleCollapsedGroup(BOT_GROUPS_GROUP_KEY)
      }
    }
  }
  void open().catch((error: unknown) =>
    toast.error(
      translate('bots.groups.createdNotOpened', 'Created “{{name}}”, but couldn’t open it.', {
        name: group.name
      }),
      {
        id: `bot-group-open:${group.id}`,
        description: botErrorText(error),
        // Time to read which computer and reach Retry.
        duration: 10000,
        action: {
          label: translate('bots.groups.retryOpen', 'Retry'),
          onClick: () => openCreatedBotGroup(group)
        }
      }
    )
  )
}

/** Opens a bot just created and shows its row; false, with a toast, when its page could not open yet. */
export async function openCreatedBot(
  bot: Bot,
  reveal = () => openBotHomeTab(bot)
): Promise<boolean> {
  if (isBotWindow()) {
    const claimed = await claimCreatedBotInCurrentWindow(bot).catch(() => false)
    if (!claimed) {
      toast.error(
        translate('bots.new.openFailed', '{{name}} was created but could not open yet.', {
          name: bot.name
        })
      )
      return false
    }
  }
  const opened = await reveal().catch(() => false)
  if (opened) {
    // The new bot's row must be visible, from any entry point.
    const { collapsedGroups, toggleCollapsedGroup } = useAppStore.getState()
    if (collapsedGroups.has(BOTS_GROUP_KEY)) {
      toggleCollapsedGroup(BOTS_GROUP_KEY)
    }
  } else {
    toast.error(
      translate('bots.new.openFailed', '{{name}} was created but could not open yet.', {
        name: bot.name
      })
    )
  }
  return opened
}
