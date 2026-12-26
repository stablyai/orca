import type { Bot } from '#shared/bot-types'
import { botHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import type { botHomeLifecycle } from '../workspaces/bot-home-lifecycle'
import { botHomePlace } from '../workspaces/bot-home-place'
import { botHomeReplacementFinalization } from '../workspaces/bot-home-replacement-finalization'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'

export function botChatReset(
  deps: BotChatDependencies,
  replace: ReturnType<typeof botHomeLifecycle>['replace'],
  underHomeLock: <T>(
    botId: string,
    of: BotHomeOf,
    work: (host: BotChatHost, bot: Bot) => Promise<T>
  ) => Promise<T>,
  underSessionLock: <T>(botId: string, root: string, work: () => Promise<T>) => Promise<T>,
  shown: (host: BotChatHost, bot: Bot, of: BotHomeOf, sessionId: string) => Promise<string>
) {
  const { pendingReplacement, finishReplacement } = botHomeReplacementFinalization(deps.bots)

  /** Starts a new Home for that person; the old conversation stops and leaves the tab bar but stays
   *  in history. Holds the retired Home's session key too, so a send into it can't race the close.
   *  `requestedBy`: the chat whose agent asked, when one did. */
  return (
    botId: string,
    of: BotHomeOf,
    requestedBy?: string,
    {
      expectedHomeSessionId,
      resumeFinalization
    }: {
      expectedHomeSessionId?: string | null
      resumeFinalization?: true
    } = {}
  ) => {
    const retrying = pendingReplacement(botId, of)
    return underHomeLock(botId, of, async (host, bot) => {
      const current = botHome(bot, of)
      if (expectedHomeSessionId !== undefined && current !== expectedHomeSessionId) {
        throw new Error('bot_home_changed')
      }
      const pending = pendingReplacement(botId, of)
      if (!pending && (resumeFinalization || retrying?.sessionId === current)) {
        if (!current) {
          throw new Error('bot_home_changed')
        }
        return { sessionId: current }
      }
      const retiring = pending ? pending.replaced : current
      return underSessionLock(botId, retiring ? botHomeRootOf(host)(retiring) : '', () =>
        pending
          ? finishReplacement(bot.id, of, pending)
          : replace(
              host,
              bot,
              of,
              requestedBy,
              botHomePlace(deps, (saved, id) => shown(host, saved, of, id))
            )
      )
    })
  }
}
