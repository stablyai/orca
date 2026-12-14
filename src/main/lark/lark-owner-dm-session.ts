// Whether a run's own conversation is the owner DM of the app one bot's proactive sends would use.
import type { Bot } from '../../shared/bot-types'
import { chooseLarkProactiveApp } from '../../shared/lark/lark-proactive-app'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { larkOwnerDmSession } from './lark-mirror'

export function ownerDmSessionOf(
  deps: {
    seam: () => ExternalConversationSeam | null
    getBots: () => readonly Bot[]
    ownerOpenIdOf: (appId: string) => string | null
  },
  sessionId: string,
  options: { botId?: string } = {}
): boolean {
  let onlyAppId: string | undefined
  if (options.botId) {
    const bot = deps.getBots().find((entry) => entry.id === options.botId)
    const chosen = bot ? chooseLarkProactiveApp(bot) : null
    if (!chosen?.ok) {
      return false
    }
    onlyAppId = chosen.appId
  }
  return larkOwnerDmSession(deps.seam, deps.ownerOpenIdOf, sessionId, onlyAppId)
}
