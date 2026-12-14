import { toast } from 'sonner'
import { botHostTarget, type BotRef } from '@/lib/bot-hosts'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botGoogleAccess,
  botMayUseGoogleAccount
} from '../../../../../shared/google/google-bot-accounts'
import { botErrorMessage } from '../bot-presentation'
import { withGoogleAccount } from './google-account-choice'
import { googleBotRead } from './set-bot-google'
import type { TurnOnBotGoogle } from './use-turn-on-bot-google'

/**
 * An account signed in or picked for the bot becomes the bot's too: Google turns on with it, or it
 * joins the bot's list, through `turnOn`, which confirms first. The grant is decided on the bot as
 * `readFresh` confirms it from its host now (a sign-in can take minutes); without that read nothing
 * is granted, since a list from before could undo changes made meanwhile. `widened` when the bot
 * can now use an account it couldn't, `had` when it already could, false when not granted.
 */
export async function giveBotGoogleAccount<
  T extends Parameters<TurnOnBotGoogle>[0] & Pick<Bot, 'googleAccounts'>
>(
  stale: T,
  email: string,
  turnOn: TurnOnBotGoogle,
  readFresh: (bot: T) => Promise<T>,
  /** The host accounts the owner saw. */
  shown: readonly string[],
  /** A change landed between the read and the save: read again once and confirm on what it has now. */
  retried = false
): Promise<'widened' | 'had' | false> {
  const read = await readFresh(stale).catch((error: unknown) => {
    toast.error(botErrorMessage(error))
    return null
  })
  if (!read) {
    return false
  }
  // A host lists its own bots as `local`: the grant and its retry stay on the bot's own host.
  const bot: T = { ...read, hostId: stale.hostId }
  const access = botGoogleAccess(bot)
  if (botMayUseGoogleAccount(access, email)) {
    return 'had'
  }
  const accounts = access.kind === 'some' ? withGoogleAccount(access.accounts, email) : [email]
  return turnOn(bot, accounts, googleBotRead(bot), [...shown, email]).then(
    (saved) => (saved ? 'widened' : false),
    (error: unknown) => {
      if (!retried) {
        return giveBotGoogleAccount(bot, email, turnOn, readFresh, shown, true)
      }
      toast.error(botErrorMessage(error))
      return false
    }
  )
}

/** The bot as its host lists it right now: a read of its own, never the last list shown. */
export async function readFreshBot(bot: BotRef): Promise<Bot> {
  const { bots } = await callRuntimeRpc<{ bots: Bot[] }>(botHostTarget(bot.hostId), 'bots.list')
  const fresh = bots.find((entry) => entry.id === bot.id)
  if (!fresh) {
    // Not shown as is: the card says its usual Try again.
    throw new Error('bot_not_listed')
  }
  return stampBotHost(bot.hostId, fresh)
}
