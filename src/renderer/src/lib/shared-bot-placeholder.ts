// A shared agent accepted here before its owner's computer answered its agent list: its row, drawn from
// the accepted share's own name and picture, until that list (or a list kept from before) replaces it.
import type { Bot } from '../../../shared/bot-types'
import { agentCardAvatar } from '../../../shared/bots/shared-with-me/shared-agent-card'
import type { SharedBotHostView } from '../../../shared/bots/shared-with-me/shared-bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

const HOME_PREFIX = 'accepted-share-'

/** The share's agent under its own id, so the host's row for it takes the same sidebar key. Its host is
 *  stamped where it is listed, as every bot's is. Only for an Accept made here: a share accepted before,
 *  or elsewhere, has no place to hold, so it waits for its host's row as it always did. */
export function sharedBotPlaceholder(view: SharedBotHostView): Bot | undefined {
  if (view.placedAt === undefined) {
    return undefined
  }
  return {
    id: view.botId,
    name: view.botName,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'shared',
    folderWorkspaceId: `${HOME_PREFIX}${view.shareId}`,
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
    createdAt: view.placedAt,
    updatedAt: view.placedAt
  }
}

/** Whether `bot` is still its share's own row: its host hasn't listed it yet. */
export function isSharedBotPlaceholder(bot: Pick<Bot, 'folderWorkspaceId'>): boolean {
  return bot.folderWorkspaceId.startsWith(HOME_PREFIX)
}
