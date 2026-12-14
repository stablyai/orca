// `bots.lark.postOwner`: a bot's own proactive message to its paired owner's Feishu/Lark DM.
import type { LarkOwnerDmPostResult } from '../../../../shared/connector-bot-lark-contract'
import { BotLarkPostOwner } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { LarkHostService } from '../../../lark/lark-host-service'
import { larkConnectorOn } from '../../../lark/lark-switch'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** Starts the Lark host when it is not up yet: the host itself, or the reason it could not start. */
async function startedHost(
  runtime: RpcContext['runtime']
): Promise<LarkHostService | string | null> {
  const lifecycle = runtime.larkHostLifecycle
  if (!lifecycle) {
    return null
  }
  const started = await lifecycle.ensureStarted()
  if (started.status === 'ready') {
    return started.host
  }
  return started.status === 'failed' ? started.reason : null
}

export const BOT_LARK_POST_OWNER_METHODS = [
  defineMethod({
    name: 'bots.lark.postOwner',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkPostOwner,
    handler: async ({ callerSessionId, text, to, appId }, ctx): Promise<LarkOwnerDmPostResult> => {
      const { runtime, pairedDeviceId } = ctx
      if (to !== undefined && !to.trim()) {
        // An explicitly blank recipient is refused; an omitted one keeps the owner default.
        throw new InvalidArgumentError('Name the owner to send to.')
      }
      runtime.bots.assertEnabled()
      // A session id names a chat only on its own host.
      const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
      if (!bot) {
        throw new InvalidArgumentError("Run this from a bot's chat.")
      }
      // The connector's lifecycle starts the host on demand and retries a cached startup failure, as
      // every other bots.lark method does; off, unconfigured and failed all post nothing.
      if (!larkConnectorOn()) {
        return { ok: false, refusal: 'connector_off' }
      }
      const host = runtime.larkHost ?? (await startedHost(runtime))
      if (!host) {
        return { ok: false, refusal: 'connector_off' }
      }
      if (typeof host === 'string') {
        return { ok: false, refusal: 'connector_start_failed', error: host }
      }
      return host.postToBotOwner({
        botId: bot.id,
        text,
        ...(to ? { to } : {}),
        ...(appId ? { appId } : {})
      })
    }
  })
]
