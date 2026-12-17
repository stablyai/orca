import { WeComBridge } from './wecom-bridge'
import { WeComMedia } from './wecom-media'
import type { WeComHostServiceDeps } from './wecom-host-service-types'
import type { LiveBot } from './wecom-status'
import type { WeComStateStore } from './wecom-state-store'
import { localSenderRole } from '../external-conversations/local-connector-admission'
export function createWeComBridge(
  deps: WeComHostServiceDeps,
  live: ReadonlyMap<string, LiveBot>,
  stateStore: WeComStateStore
): WeComBridge {
  const media = new WeComMedia(deps.userDataPath)
  void media.cleanup()
  return new WeComBridge({
    media,
    authorizeReply: ({ wecomBotId, senderUserId, installationId }) => {
      const credential = live.get(wecomBotId)?.credential
      const bot = deps.getBots().find((b) => b.id === credential?.botId)
      if (bot?.paused || (!bot && credential)) {
        return 'defer'
      }
      return !!(
        bot &&
        senderUserId &&
        credential?.ownerWecomUserId &&
        installationId &&
        installationId === credential.installationId &&
        localSenderRole(bot, 'wecom', wecomBotId, credential.ownerWecomUserId, senderUserId)
      )
    },
    active: ({ credential, senderUserId, role }) => {
      const bot = deps.getBots().find((b) => b.id === credential.botId)
      const node = live.get(credential.wecomBotId)
      return (
        !!bot &&
        !bot.paused &&
        node?.credential === credential &&
        node.connectionState !== 'taken_over' &&
        localSenderRole(
          bot,
          'wecom',
          credential.wecomBotId,
          credential.ownerWecomUserId,
          senderUserId
        ) === role
      )
    },
    seam: () => deps.seam?.() ?? null,
    host: () => deps.host?.() ?? {},
    stateStore,
    post: async (id, chat, text) => {
      const client = live.get(id)?.client
      if (!client) {
        throw new Error('wecom_not_connected')
      }
      await client.post(chat, text)
    },
    send: async (wecomBotId, reqId, body) => {
      const client = live.get(wecomBotId)?.client
      if (!client) {
        throw new Error('wecom_not_connected')
      }
      await client.reply(reqId, body)
    },
    listBotIds: () =>
      [...live.keys()].filter((id) => live.get(id)?.connectionState === 'connected'),
    replyJournal: () => deps.replyJournal?.() ?? null,
    ...(deps.placeholderWaitMs !== undefined ? { placeholderWaitMs: deps.placeholderWaitMs } : {}),
    ...(deps.now ? { now: deps.now } : {})
  })
}
