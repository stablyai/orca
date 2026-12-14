// Owner confirmation and account removal for the Weixin host: what changes on disk and in the bot record.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorWeixinAccountStatus } from '../../shared/connector-bot-weixin-contract'
import type { WeixinAccountCredential, WeixinCredentialStore } from './weixin-credential-store'
import type { WeixinLoginAccount } from './weixin-login-session'
import type { WeixinStateStore } from './weixin-state-store'

export type WeixinUpdateBotFn = (botId: string, updater: (bot: Bot) => Bot) => Promise<unknown>

export type WeixinAccountDeps = {
  credentialStore: WeixinCredentialStore
  stateStore: WeixinStateStore
  getBots: () => readonly Bot[]
  updateBot?: WeixinUpdateBotFn
  stopPoller: (ilinkBotId: string) => Promise<void>
  /** Marks the leaving account's owed answers handled, so no record dangles. */
  clearOwedReplies?: (ilinkBotId: string) => Promise<void>
  onAccountDropped: (ilinkBotId: string) => void
  /** Writes the saved account back into the host's live copy, unless it was replaced meanwhile. */
  onAccountUpdated?: (credential: WeixinAccountCredential) => void
  onStateChanged?: () => void
  toStatus: (credential: WeixinAccountCredential) => ConnectorWeixinAccountStatus
}

/** One account per bot: a new bind replaces the old one, keeping an owner only for the same account. */
export async function attachWeixinLoginAccount(
  deps: WeixinAccountDeps & {
    activate: (credential: WeixinAccountCredential) => void
    isLive: () => boolean
    startWatching: () => void
  },
  botId: string,
  account: WeixinLoginAccount
): Promise<ConnectorWeixinAccountStatus> {
  const previous = await deps.credentialStore
    .listAccounts()
    .then((accounts) =>
      accounts.filter((entry) => entry.botId === botId && entry.ilinkBotId !== account.ilinkBotId)
    )
  const existing = await deps.credentialStore.getAccount(account.ilinkBotId)
  // A new sign-in for the same account keeps its owner and dedupe progress but retires every
  // context the old sign-in held, so no answer is posted with a token from before the scan.
  // The old poller is stopped first: its in-flight batch finishes and writes before the cleanup,
  // so nothing it bound can outlive the sign-in it belonged to.
  if (existing && existing.botToken !== account.botToken) {
    await deps.stopPoller(account.ilinkBotId)
    await deps.stateStore.dropBindingsForAccount(account.ilinkBotId).catch(() => undefined)
  }
  const credential = await deps.credentialStore.saveAccount({
    ilinkBotId: account.ilinkBotId,
    botToken: account.botToken,
    baseUrl: account.baseUrl,
    botId,
    ...(account.scanUserId ? { scanUserId: account.scanUserId } : {}),
    ...(existing?.ownerUserId ? { ownerUserId: existing.ownerUserId } : {}),
    ...(existing?.ownerName ? { ownerName: existing.ownerName } : {}),
    ...(existing?.botName ? { botName: existing.botName } : {})
  })
  for (const old of previous) {
    await detachWeixinAccount(deps, old.ilinkBotId, { keepRecord: true })
  }
  await deps.updateBot?.(botId, (bot) => ({
    ...bot,
    weixinAccounts: [
      {
        ilinkBotId: credential.ilinkBotId,
        ...(credential.botName ? { botName: credential.botName } : {}),
        ...(credential.scanUserId ? { scanUserId: credential.scanUserId } : {}),
        ...(credential.ownerUserId ? { ownerUserId: credential.ownerUserId } : {}),
        ...(credential.ownerName ? { ownerName: credential.ownerName } : {})
      }
    ]
  }))
  if (deps.isLive()) {
    deps.activate(credential)
    deps.startWatching()
  }
  deps.onStateChanged?.()
  return deps.toStatus(credential)
}

/** The only way a Weixin sender becomes the owner whose messages may wake the bot. */
export async function confirmWeixinOwner(
  deps: WeixinAccountDeps,
  ilinkBotId: string,
  userId: string,
  name?: string
): Promise<ConnectorWeixinAccountStatus | null> {
  const updated = await deps.credentialStore.updateAccount(ilinkBotId, {
    ownerUserId: userId,
    ...(name ? { ownerName: name } : {})
  })
  if (!updated) {
    return null
  }
  await deps.stateStore.clearPendingOwner(ilinkBotId)
  await deps.stateStore.flush().catch(() => undefined)
  // The router and the card read the host's live copy, so it changes before anyone is notified.
  deps.onAccountUpdated?.(updated)
  await deps.updateBot?.(updated.botId, (bot) => ({
    ...bot,
    weixinAccounts: (bot.weixinAccounts ?? []).map((entry) =>
      entry.ilinkBotId === ilinkBotId
        ? { ...entry, ownerUserId: userId, ...(name ? { ownerName: name } : {}) }
        : entry
    )
  }))
  deps.onStateChanged?.()
  return deps.toStatus(updated)
}

/** Removes the token, the cursor, the claims and every bound context with the account. */
export async function detachWeixinAccount(
  deps: WeixinAccountDeps,
  ilinkBotId: string,
  options?: { keepRecord?: boolean }
): Promise<void> {
  const known = (await deps.credentialStore.getAccount(ilinkBotId)) ?? null
  deps.onAccountDropped(ilinkBotId)
  await deps.stopPoller(ilinkBotId) // else a running handler rewrites purged state
  await deps.clearOwedReplies?.(ilinkBotId).catch(() => undefined)
  await deps.credentialStore.deleteAccount(ilinkBotId)
  await deps.stateStore.purgeAccount(ilinkBotId).catch(() => undefined)
  await deps.stateStore.flush().catch(() => undefined)
  if (!options?.keepRecord) {
    const botId = known?.botId ?? weixinAccountBotId(deps.getBots(), ilinkBotId)
    if (botId) {
      await deps.updateBot?.(botId, (bot) => ({
        ...bot,
        weixinAccounts: (bot.weixinAccounts ?? []).filter(
          (entry) => entry.ilinkBotId !== ilinkBotId
        )
      }))
    }
  }
  deps.onStateChanged?.()
}

export function weixinAccountBotId(bots: readonly Bot[], ilinkBotId: string): string | null {
  for (const bot of bots) {
    if ((bot.weixinAccounts ?? []).some((entry) => entry.ilinkBotId === ilinkBotId)) {
      return bot.id
    }
  }
  return null
}

/** A deleted bot's accounts go with it, whether or not this host had them live. */
export async function forgetWeixinBot(deps: WeixinAccountDeps, botId: string): Promise<void> {
  const saved = await deps.credentialStore
    .listAccounts()
    .then((accounts) => accounts.filter((entry) => entry.botId === botId))
    .catch(() => [])
  for (const account of saved) {
    await detachWeixinAccount(deps, account.ilinkBotId)
  }
  await deps.credentialStore.deleteAccountsForBot(botId).catch(() => undefined)
}
