// A shared agent accepted here before its owner's computer answered its agent list: its row, drawn from
// the accepted share's own name and picture, until that list (or a list kept from before) replaces it.
import type { Bot } from '#shared/bot-types'
import { agentCardAvatar } from '#shared/bots/shared-with-me/shared-agent-card'
import type { BotSharePage } from '#shared/bots/sharing/bot-share-page'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  rawFolderWorkspaceIdOf,
  sharedFolderWorkspaceId
} from '#shared/workspace/identity/shared-folder-workspace-id'

const HOME_PREFIX = 'accepted-share-'
const VIEW_ONLY_HOME_PREFIX = 'view-only-share-'

/** The share's agent under its own id, so the host's row for it takes the same sidebar key. Its host is
 *  stamped where it is listed, as every bot's is. Only for an Accept made here: a share accepted before,
 *  or elsewhere, has no place to hold, so it waits for its host's row as it always did. */
export function sharedBotPlaceholder(view: SharedBotHostView): Bot | undefined {
  return view.placedAt === undefined ? undefined : shareRow(view, `${HOME_PREFIX}${view.shareId}`)
}

/** The row of an agent this person may only view, whose host lists nothing to them. It takes nothing
 *  from the page but the name, picture and pause; with no page read, its share's own. */
export function viewOnlyBotRow(view: SharedBotHostView, page: BotSharePage | null): Bot {
  const home = `${VIEW_ONLY_HOME_PREFIX}${view.shareId}`
  // Scoped as a kept shared row's is, so its home keeps one id across a restart.
  const row = shareRow(view, sharedFolderWorkspaceId(view.shareId, home))
  if (!page) {
    return row
  }
  const { avatarColor: _color, avatarOutfit: _outfit, ...rest } = row
  return {
    ...rest,
    name: page.name,
    paused: page.paused,
    avatar: page.avatar,
    ...(page.avatarColor ? { avatarColor: page.avatarColor } : {}),
    ...(page.avatarOutfit ? { avatarOutfit: page.avatarOutfit } : {})
  }
}

function shareRow(view: SharedBotHostView, folderWorkspaceId: string): Bot {
  const placedAt = view.placedAt ?? 0
  return {
    id: view.botId,
    name: view.botName,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'shared',
    folderWorkspaceId,
    agent: 'claude',
    ...agentCardAvatar(view.agentCard),
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    ...(view.sidebarOrder !== undefined ? { sidebarOrder: view.sidebarOrder } : {}),
    createdAt: placedAt,
    updatedAt: placedAt
  }
}

/** Whether `bot` is still its share's own row: its host hasn't listed it yet. */
export function isSharedBotPlaceholder(bot: Pick<Bot, 'folderWorkspaceId'>): boolean {
  return bot.folderWorkspaceId.startsWith(HOME_PREFIX)
}

/** Whether `bot` is one this person may only view: it has a page and nothing else to open. */
export function isViewOnlyBotRow(bot: Partial<Pick<Bot, 'folderWorkspaceId'>>): boolean {
  const home = bot.folderWorkspaceId
  return home !== undefined && rawFolderWorkspaceIdOf(home).startsWith(VIEW_ONLY_HOME_PREFIX)
}
