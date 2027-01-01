// The saved accounts a bot's owner can choose from, and the ones chosen; never shown to a teammate.
import { BOT_ACCOUNT_REFUSAL } from '#shared/bots/settings/bot-accounts'
import type { BotRosterEntry } from '#shared/bot-roster'
import {
  botAccountProviderChoices,
  namedBotAccounts
} from '../../../../../bots/accounts/bot-account-choices'
import { defineMethod, notShared, type RpcContext } from '../../../core'
import { ownersRequestOnly } from '../access/owner-turn'

export const BOT_ACCOUNTS_LIST_METHOD = defineMethod({
  name: 'bots.accounts.list',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: null,
  handler: async (_params, context) => {
    await ownersRequestOnly(context, BOT_ACCOUNT_REFUSAL)
    return { providers: botAccountProviderChoices(context.runtime.parts.chatHost.savedAccountHost) }
  }
})

/** Each bot's chosen accounts by name; null for a caller that isn't its owner or asked by them. */
export async function botAccountsForOwner(
  context: RpcContext
): Promise<((botId: string) => BotRosterEntry['accounts']) | null> {
  const { runtime } = context
  const chosen = new Map(
    runtime.parts.bots.records.list().map(({ id, accounts }) => [id, accounts])
  )
  if (![...chosen.values()].some(Boolean)) {
    return null
  }
  const owner = await ownersRequestOnly(context, BOT_ACCOUNT_REFUSAL).then(
    () => true,
    () => false
  )
  return owner
    ? (botId) => namedBotAccounts(chosen.get(botId), runtime.parts.chatHost.savedAccountHost)
    : null
}
