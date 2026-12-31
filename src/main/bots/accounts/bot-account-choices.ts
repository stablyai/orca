// What a bot's owner can pick its accounts from on this host, and the check of what they picked.
import {
  BOT_ACCOUNTS_UNREADABLE,
  BOT_ACCOUNTS_UNRECOGNIZED,
  botAccountChoice,
  repairedBotAccounts,
  withBotAccount,
  type BotAccountEdit,
  type BotAccountProviderChoice,
  type BotAccounts
} from '#shared/bots/settings/bot-accounts'
import {
  SAVED_ACCOUNT_PROVIDERS,
  type SavedAccount,
  type SavedAccountHost,
  type SavedAccountProviders,
  type SavedAccountSessions
} from '../../saved-accounts/saved-account-providers'
import { BotAccountError } from './bot-account-error'

const UNAVAILABLE: Record<NonNullable<SavedAccount['unavailable']>, string> = {
  'signed-out': 'signed out',
  'other-system': 'saved in WSL, where bots do not run'
}

export const hasOwnProvider = (map: object, key: string): boolean => Object.hasOwn(map, key)

/** The account a saved id names, ready to start a session; throws in words for the bot's owner. */
export function usableSavedAccount(
  label: string,
  sessions: SavedAccountSessions,
  accountId: string,
  host: SavedAccountHost
): SavedAccount {
  let account: SavedAccount | undefined
  try {
    account = sessions.accounts(host).find(({ id }) => id === accountId)
  } catch {
    throw new BotAccountError(`Orca can't read this computer's saved ${label} accounts.`)
  }
  if (!account) {
    throw new BotAccountError(`The ${label} account chosen for this bot is no longer in Orca.`)
  }
  if (account.unavailable) {
    throw new BotAccountError(
      `The ${label} account chosen for this bot, ${account.label}, is ${UNAVAILABLE[account.unavailable]}.`
    )
  }
  return account
}

/** Every provider a bot can have its own account for; none listed where they can't be read. */
export function botAccountProviderChoices(
  host: SavedAccountHost,
  providers: SavedAccountProviders = SAVED_ACCOUNT_PROVIDERS
): BotAccountProviderChoice[] {
  return Object.entries(providers).flatMap(([provider, { label, agents, sessions }]) => {
    if (sessions === 'one-at-a-time') {
      return []
    }
    try {
      const accounts = sessions.accounts(host).map(({ id, label: name, unavailable }) => ({
        id,
        label: name,
        ...(unavailable ? { unavailable: UNAVAILABLE[unavailable] } : {})
      }))
      return [{ provider, label, agents: [...agents], accounts }]
    } catch {
      return [{ provider, label, agents: [...agents], accounts: [] }]
    }
  })
}

/** Each account a bot has of its own, by name where this host still knows it. */
export function namedBotAccounts(
  accounts: BotAccounts | undefined,
  host: SavedAccountHost,
  providers: SavedAccountProviders = SAVED_ACCOUNT_PROVIDERS
): { provider: string; account: string }[] {
  return Object.entries(accounts ?? {}).map(([provider, id]) => {
    if (provider === BOT_ACCOUNTS_UNRECOGNIZED) {
      return { provider, account: `unreadable; clear it with ${provider}=default` }
    }
    if (id === null) {
      return { provider, account: 'unreadable; set it again' }
    }
    const sessions = hasOwnProvider(providers, provider) ? providers[provider]!.sessions : null
    if (sessions === null || sessions === 'one-at-a-time') {
      return { provider, account: `${id} (not supported by this Orca)` }
    }
    try {
      const found = sessions.accounts(host).find((account) => account.id === id)
      const state = found ? found.unavailable && UNAVAILABLE[found.unavailable] : 'removed'
      return { provider, account: `${found?.label ?? id}${state ? ` (${state})` : ''}` }
    } catch {
      return { provider, account: id }
    }
  })
}

/** `accounts` with one provider's account changed to the one its owner named; throws, saving
 *  nothing, unless exactly one usable account on this host answers to that name. */
export function changedBotAccounts(
  saved: BotAccounts | undefined,
  edit: BotAccountEdit,
  host: SavedAccountHost,
  providers: SavedAccountProviders = SAVED_ACCOUNT_PROVIDERS
): BotAccounts | undefined {
  const { provider, account: wanted } = edit
  // An unreadable value is settled one provider at a time: the others keep refusing to start.
  const accounts =
    saved && provider !== BOT_ACCOUNTS_UNREADABLE && hasOwnProvider(saved, BOT_ACCOUNTS_UNREADABLE)
      ? repairedBotAccounts(Object.keys(providers))
      : saved
  // Whatever is saved can be cleared, even for a provider this version doesn't know.
  if (
    wanted === null &&
    (provider === BOT_ACCOUNTS_UNREADABLE ||
      hasOwnProvider(accounts ?? {}, provider) ||
      (hasOwnProvider(providers, provider) && botAccountChoice(accounts, provider) === null))
  ) {
    return withBotAccount(accounts, provider, null)
  }
  const entry = hasOwnProvider(providers, provider) ? providers[provider]! : null
  if (!entry) {
    const known = Object.keys(providers).filter(
      (key) => providers[key]!.sessions !== 'one-at-a-time'
    )
    throw new BotAccountError(
      `Orca on this bot's computer saves no accounts for "${provider}". Use one of: ${known.join(', ')}.`
    )
  }
  const { label, sessions } = entry
  if (sessions === 'one-at-a-time') {
    throw new BotAccountError(
      `${label} runs one account at a time on a computer, so a bot can't have its own. It uses the one selected there.`
    )
  }
  if (wanted === null) {
    return accounts
  }
  const listed = sessions.accounts(host)
  const needle = wanted.toLowerCase()
  const byId = listed.filter(({ id }) => id === wanted)
  const matches = byId.length
    ? byId
    : listed.filter(({ names }) => names.some((name) => name.toLowerCase() === needle))
  if (matches.length === 0) {
    throw new BotAccountError(
      `No ${label} account "${wanted}" is saved on this bot's computer. Add it there in Settings → Accounts.`
    )
  }
  if (matches.length > 1) {
    throw new BotAccountError(
      `Several ${label} accounts match "${wanted}"; pass one of their ids: ${matches.map(({ id }) => id).join(', ')}.`
    )
  }
  return withBotAccount(
    accounts,
    provider,
    usableSavedAccount(label, sessions, matches[0]!.id, host).id
  )
}
