// A bot's sessions run for the bot, not for a tab: closing one's tab hides it and its agent keeps going.
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { areHostBotsEnabled } from './bot-team-policy'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotController } from './bot-controller'

// Partial test hosts may omit deps; tab close already tolerates them.
type SessionLookup = {
  deps?: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'> }
}

/** The bot whose home a session lives in; null for any other session. */
export function botOfSession(
  bots: Pick<BotController, 'list'>,
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): Bot | null {
  const workspaceId = host?.deps?.store.getConversation(sessionId)?.location.workspaceId
  return botOfHomeWorkspace(bots.list(), workspaceId)
}

/** O(1)-per-lookup session-to-bot-id resolver over a fixed bot list, indexed lazily on first call. */
export function createSessionBotIdLookup(
  liveBots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[],
  host: SessionLookup | null = getStructuredAgentSessionHost()
): (sessionId: string) => string | null {
  let byWorkspace: Map<string, string> | null = null
  return (sessionId) => {
    const workspaceId = host?.deps?.store.getConversation(sessionId)?.location.workspaceId
    if (!workspaceId) {
      return null
    }
    if (!byWorkspace) {
      byWorkspace = new Map()
      for (const bot of liveBots) {
        if (typeof bot.folderWorkspaceId !== 'string' || bot.folderWorkspaceId.length === 0) {
          continue
        }
        const key = folderWorkspaceKey(bot.folderWorkspaceId)
        if (!byWorkspace.has(key)) {
          byWorkspace.set(key, bot.id)
        }
      }
    }
    return byWorkspace.get(workspaceId) ?? null
  }
}

/** Whether a session lives in a bot's home, where a closed tab leaves it running in the bot's Activity. */
export function runsForBot(
  bots: Pick<BotController, 'list'>,
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): boolean {
  return botOfSession(bots, sessionId, host) !== null
}

/** The bot whose home `workspaceId` is names every chat there; with bots off a home is a plain folder. */
export function homeBotName(
  store:
    | {
        getSettings?: () => Partial<Pick<GlobalSettings, 'botsEnabled'>>
        getBots?: () => readonly Pick<Bot, 'name' | 'folderWorkspaceId'>[]
      }
    | null
    | undefined,
  workspaceId: string
): string | null {
  return areHostBotsEnabled(store?.getSettings?.())
    ? (botOfHomeWorkspace(store?.getBots?.() ?? [], workspaceId)?.name ?? null)
    : null
}
