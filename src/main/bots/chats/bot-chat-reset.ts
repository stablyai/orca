import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { Bot } from '#shared/bot-types'
import { botHome, botHomeOpenable, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import type { botHomeLifecycle } from '../workspaces/bot-home-lifecycle'
import { botHomePlace } from '../workspaces/bot-home-place'
import { resumeHomeHandoff, homeHandoff } from '../workspaces/bot-home-replacement-finalization'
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
  ): Promise<RpcResultByMethod['bots.chat.reset']> => {
    return underHomeLock(botId, of, async (host, bot) => {
      if (!botHomeOpenable(bot, of)) {
        throw new Error('bot_not_shared')
      }
      const current = botHome(bot, of)
      if (expectedHomeSessionId !== undefined && current !== expectedHomeSessionId) {
        throw new Error('bot_home_changed')
      }
      const receipt =
        current && host.deps.store.getConversation(current) ? homeHandoff(bot, of) : undefined
      if (resumeFinalization && (!expectedHomeSessionId || !receipt)) {
        throw new Error('bot_home_handoff_not_found')
      }
      const pending = receipt && receipt.stage < 4
      if (resumeFinalization && !pending && receipt) {
        return {
          sessionId: receipt.sessionId,
          ...(receipt.queueRetained ? { queueRetained: true as const } : {})
        }
      }
      if (!resumeFinalization && pending) {
        // Finish the pending handoff first, so an explicit new chat heals one a one-off error left
        // behind instead of only reporting it; a persistently failing one still reports pending.
        const finished = await underSessionLock(
          botId,
          receipt.replaced ? botHomeRootOf(host)(receipt.replaced) : '',
          () => resumeHomeHandoff(deps, host, bot, of, receipt)
        )
        if (finished.finalizationPending) {
          return finished
        }
        const fresh = deps.bots.list().find((entry) => entry.id === botId) ?? bot
        const outcome = await underSessionLock(botId, botHomeRootOf(host)(receipt.sessionId), () =>
          replace(
            host,
            fresh,
            of,
            requestedBy,
            botHomePlace(deps, (saved, id) => shown(host, saved, of, id))
          )
        )
        // The new Home keeps reporting cards a previous leg had to leave behind.
        return finished.queueRetained ? { ...outcome, queueRetained: true as const } : outcome
      }
      const retiring = pending ? receipt.replaced : current
      return underSessionLock(botId, retiring ? botHomeRootOf(host)(retiring) : '', () =>
        pending
          ? resumeHomeHandoff(deps, host, bot, of, receipt)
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

export function showBotHome(deps: BotChatDependencies) {
  /** The owner's Home is shown again if its tab was closed. A teammate's is returned as it is: it
   *  takes mail with its tab closed, so nothing reopens a tab the owner closed. */
  return async (host: BotChatHost, bot: Bot, of: BotHomeOf, sessionId: string): Promise<string> => {
    // Already visible in the durable store: repair a missing live snapshot without reloading the host tab index.
    if (
      of === 'owner' &&
      (host.deps.store.isSessionTabVisible?.(sessionId) !== true ||
        deps.syncVisibleTab?.(host, bot, sessionId) === false)
    ) {
      await deps.showTab(bot, sessionId)
    }
    return sessionId
  }
}
