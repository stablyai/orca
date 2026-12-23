import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import {
  claimCreatedBotGroupInCurrentWindow,
  claimCreatedBotInCurrentWindow
} from '@/lib/workspace/ownership/claim-created-in-window'
import {
  isBotWindow,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import {
  sidebarSectionTabs,
  sidebarSectionVisibility
} from '@/components/sidebar/sidebar-section-visibility'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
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
    await openBotGroup(group)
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
    const state = useAppStore.getState()
    const tabs = isSecondaryAppWindow()
      ? []
      : sidebarSectionTabs(
          state.settings,
          sidebarSectionVisibility(state.settings, selectBotsEnabled(state))
        )
    if (tabs.length > 1) {
      const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
      if (
        tabs.includes('bots') &&
        state.activeView === 'terminal' &&
        state.activeWorkspaceExecutionHostId === bot.hostId &&
        getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) === worktreeId
      ) {
        appStoreActions.revealWorktreeInSidebar(worktreeId, {
          executionHostId: bot.hostId,
          behavior: 'auto'
        })
      }
    } else if (state.collapsedGroups.has(BOTS_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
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
