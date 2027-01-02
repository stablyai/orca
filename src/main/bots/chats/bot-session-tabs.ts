// A bot's sessions run for the bot, not for a tab: closing one's tab hides it and its agent keeps going.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { areHostBotsEnabled } from '../access/bot-team-policy'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotController } from '../core/bot-controller'

// Partial test hosts may omit deps; tab close already tolerates them.
type SessionLookup = {
  deps?: {
    store: {
      getConversation: (sessionId: string) => Pick<AgentSessionRecord, 'location'> | null
    }
  }
}

/** The bot whose home a session lives in, or the Project Bot owning an owner direct chat in one of its
 *  Project worktrees/folders; null for dispatched workers and any other session. */
export function botOfSession(
  bots: Pick<BotController, 'list'> & Partial<Pick<BotController, 'projectBotForSession'>>,
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): Bot | null {
  const location = host?.deps?.store.getConversation(sessionId)?.location
  if (!location) {
    return null
  }
  return (
    botOfHomeWorkspace(bots.list(), location.workspaceId) ??
    bots.projectBotForSession?.(sessionId, location) ??
    null
  )
}

/** Whether a session lives in a bot's home, where a closed tab leaves it running in the bot's Activity. */
export function runsForBot(
  bots: Pick<BotController, 'list'>,
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): boolean {
  const workspaceId = host?.deps?.store.getConversation(sessionId)?.location.workspaceId
  return botOfHomeWorkspace(bots.list(), workspaceId) !== null
}

/** The bot whose home `workspaceId` is names every chat there; with bots off a home is a plain folder. */
export function homeBotName(
  store:
    | {
        getSettings?: () => Partial<Pick<GlobalSettings, 'botsEnabled'>>
        getBots: () => readonly Pick<Bot, 'name' | 'folderWorkspaceId'>[]
      }
    | null
    | undefined,
  workspaceId: string
): string | null {
  return areHostBotsEnabled(store?.getSettings?.())
    ? (botOfHomeWorkspace(store?.getBots() ?? [], workspaceId)?.name ?? null)
    : null
}
