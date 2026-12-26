import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import {
  claimCreatedBotGroupInCurrentWindow,
  claimCreatedBotInCurrentWindow
} from '@/lib/workspace/ownership/claim-created-in-window'
import { isSecondarySidebarWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import type { Bot } from '#shared/bot-types'
import { readRepresentedProjectBotKeys } from '@/components/sidebar/worktree-list/listing/project-bot-representation'
import {
  computeRepresentedProjectBotKeys,
  isProjectOwnedBot,
  projectBotHostKey
} from '#shared/bots/workspaces/project-bot'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botErrorText } from '../core/bot-presentation'

/** Opens a group just made. It exists now, so a failed open is a toast with Retry: pressing
 *  Create again would make a second group. */
export function openCreatedBotGroup(group: BotGroup): void {
  const open = async (): Promise<void> => {
    if (isSecondarySidebarWindow()) {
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
  if (isSecondarySidebarWindow()) {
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
    // Expand upper Bots whenever the newly created bot is not represented under a Projects header.
    const { collapsedGroups, toggleCollapsedGroup, groupBy, projects, projectHostSetups, repos } =
      useAppStore.getState()
    const botKey = projectBotHostKey(bot)
    const publishedRepresented = readRepresentedProjectBotKeys()
    const representedInProjects =
      isProjectOwnedBot(bot) &&
      groupBy === 'repo' &&
      ((publishedRepresented?.has(botKey) ?? false) ||
        computeRepresentedProjectBotKeys({
          bots: [bot],
          projects,
          projectHostSetups,
          repos,
          projectsGroupedByRepo: true
        }).has(botKey))
    if (!representedInProjects && collapsedGroups.has(BOTS_GROUP_KEY)) {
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
