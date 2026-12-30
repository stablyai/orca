// Setup helpers for the `bots.wecom.*` RPC methods: subscribe first, save only once WeCom accepted.
import {
  WECOM_BOT_ID_PATTERN,
  WECOM_CONNECT_ERRORS,
  type ConnectorWeComConnectResult
} from '#shared/connector-bot-wecom-contract'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import type { Bot } from '#shared/bot-types'
import type { WeComBotCredentialInput } from './wecom-credential-store'
import type { WeComHostService } from './wecom-host-service'

export type WeComCredentialRecovery = {
  overwriteAndStart: (cred: WeComBotCredentialInput) => Promise<WeComHostService>
}

export type WeComConnectInput = {
  botId: string
  wecomBotId: string
  secret: string
  /** Reconnects an existing link with a new Secret; must equal `wecomBotId`. */
  replaceWecomBotId?: string
}

const connected = (host: WeComHostService, botId: string, wecomBotId: string) =>
  host.listBotStates(botId).then((bots): ConnectorWeComConnectResult => {
    const bot = bots.find((entry) => entry.wecomBotId === wecomBotId)
    return bot?.wsState === 'connected'
      ? { status: 'connected', bot, ...(bot.pairingCode ? { pairingCode: bot.pairingCode } : {}) }
      : { status: 'unreachable', error: WECOM_CONNECT_ERRORS.unreachable }
  })

const failed = (
  outcome: Exclude<Awaited<ReturnType<WeComHostService['connectBot']>>, { kind: 'connected' }>
): ConnectorWeComConnectResult =>
  outcome.kind === 'auth_error'
    ? {
        status: 'auth_error',
        error: WECOM_CONNECT_ERRORS.invalidCredentials,
        ...(outcome.detail ? { detail: outcome.detail } : {})
      }
    : { status: 'unreachable', error: WECOM_CONNECT_ERRORS.unreachable }

/** One BotID's setup at a time, so a second call checks the first one's saved link. */
const connecting = new Map<string, Promise<unknown>>()

export function serializeWecomConnect<T>(wecomBotId: string, run: () => Promise<T>): Promise<T> {
  const previous = connecting.get(wecomBotId) ?? Promise.resolve()
  const result = previous.then(run, run)
  const chain = result.then(
    () => undefined,
    () => undefined
  )
  connecting.set(wecomBotId, chain)
  void chain.then(() => {
    if (connecting.get(wecomBotId) === chain) {
      connecting.delete(wecomBotId)
    }
  })
  return result
}

/** Everything checked before the Secret goes near the socket; null when it may connect. */
export function wecomConnectRefusal(bots: Bot[], input: WeComConnectInput): string | null {
  if (input.replaceWecomBotId && input.replaceWecomBotId !== input.wecomBotId) {
    return 'wecom_bot_id_mismatch'
  }
  if (!bots.some((bot) => bot.id === input.botId)) {
    return WECOM_CONNECT_ERRORS.botNotFound
  }
  const linked = (bots.find((bot) => bot.id === input.botId)?.wecomBots ?? []).filter(
    (link) => link.wecomBotId !== input.wecomBotId
  )
  if (linked.length >= BOT_MAX_CONNECTOR_WORKSPACES) {
    return WECOM_CONNECT_ERRORS.tooManyLinks
  }
  if (
    bots.some(
      (bot) =>
        bot.id !== input.botId &&
        (bot.wecomBots ?? []).some((link) => link.wecomBotId === input.wecomBotId)
    )
  ) {
    return WECOM_CONNECT_ERRORS.alreadyLinked
  }
  if (!WECOM_BOT_ID_PATTERN.test(input.wecomBotId)) {
    return WECOM_CONNECT_ERRORS.invalidCredentials
  }
  return null
}

export async function connectAndSaveWecomBot(
  host: WeComHostService | null,
  input: WeComConnectInput,
  recovery?: WeComCredentialRecovery,
  /** Asked at the save point: a teammate whose access ended during the subscribe must not save. */
  requireAccess?: () => void
): Promise<ConnectorWeComConnectResult> {
  if (!host && !recovery) {
    throw new Error('wecom_off')
  }
  const links = input.replaceWecomBotId ? await host?.listBotStates(input.botId) : undefined
  const ownerWeComUserId = links?.find(
    (bot) => bot.wecomBotId === input.replaceWecomBotId
  )?.ownerWeComUserId
  const credInput: WeComBotCredentialInput = {
    wecomBotId: input.wecomBotId,
    secret: input.secret,
    botId: input.botId,
    ...(ownerWeComUserId ? { ownerWeComUserId } : {})
  }
  // One WeCom bot allows one live connection, so the host's socket is the probe: nothing is saved
  // until WeCom accepted the subscribe.
  const active = host ?? (await recovery!.overwriteAndStart(credInput))
  const outcome = await active.connectBot(credInput)
  if (outcome.kind !== 'connected') {
    if (!host) {
      await active.disconnectBot(input.wecomBotId, { deleteCredentials: true })
    }
    return failed(outcome)
  }
  try {
    requireAccess?.()
  } catch (error) {
    // The subscribe already opened a socket; leave no installation from a caller that lost access.
    await active.disconnectBot(input.wecomBotId, { deleteCredentials: !host })
    throw error
  }
  await active.saveBot(credInput)
  return connected(active, input.botId, input.wecomBotId)
}

/** Retry after a refused or replaced subscription: the stored Secret again. */
export async function retryWecomBot(
  host: WeComHostService,
  wecomBotId: string
): Promise<ConnectorWeComConnectResult> {
  const stored = await host.credentialStore.getBot(wecomBotId)
  if (!stored) {
    return { status: 'auth_error', error: 'bot_not_found' }
  }
  const outcome = await host.connectBot(stored)
  return outcome.kind === 'connected' ? connected(host, stored.botId, wecomBotId) : failed(outcome)
}
