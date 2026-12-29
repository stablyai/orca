import { join } from 'node:path'
import type { RecordedMessageOp } from '../lark/__tests__/fake-lark-http-types'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import { makeScoutBot } from './owner-dm-regression.test-fixture'

export const APP_A = {
  appId: 'cli_a1b2c3d4e5f60001',
  appSecret: 'sec_review5_app_a001',
  botOpenId: 'ou_bot_review5_a',
  botName: 'ScoutA',
  ownerOpenId: 'ou_owner_a',
  chatId: 'oc_owner_a'
}

export const APP_B = {
  appId: 'cli_a1b2c3d4e5f60002',
  appSecret: 'sec_review5_app_b002',
  botOpenId: 'ou_bot_review5_b',
  botName: 'ScoutB',
  ownerOpenId: 'ou_owner_b',
  chatId: 'oc_owner_b'
}

export function summarizeLarkDestinations(ops: readonly RecordedMessageOp[], needle: string) {
  const originByMsgId = new Map<string, string>()
  for (const op of ops) {
    if ((op.kind === 'send' || op.kind === 'reply') && op.targetId) {
      originByMsgId.set(op.messageId, op.targetId)
    }
  }
  return ops
    .filter((op) => op.content?.includes(needle))
    .map((op) => {
      const rootTarget =
        op.kind === 'patch' && op.targetId
          ? (originByMsgId.get(op.targetId) ?? op.targetId)
          : op.targetId
      const bucket =
        rootTarget?.includes('owner_a') || rootTarget?.includes('_a_')
          ? 'appA'
          : rootTarget?.includes('owner_b') || rootTarget?.includes('_b_')
            ? 'appB'
            : `other:${rootTarget ?? 'unknown'}`
      return {
        kind: op.kind,
        messageId: op.messageId,
        targetId: op.targetId,
        rootTarget,
        bucket
      }
    })
}

export async function setupTwoAppLarkHarness(
  cleanups: (() => void | Promise<void>)[],
  selected: string
) {
  const bot = makeScoutBot()
  bot.chatSessionId = HOME_CHAT_ID
  bot.larkApps = [
    { appId: APP_A.appId, region: 'lark', ownerOpenId: APP_A.ownerOpenId },
    { appId: APP_B.appId, region: 'lark', ownerOpenId: APP_B.ownerOpenId }
  ]
  let active: LarkHostService | null = null
  const h = createRealSeamHarness(bot, () => active?.repliesFilled())
  cleanups.push(() => h.close(), h.installChatHost())
  h.addOwnerChat(selected)

  const server = new FakeLarkServer()
  server.registerApp(APP_A)
  server.registerApp(APP_B)
  await server.start()
  cleanups.push(() => server.close())

  const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
  await credStore.saveApp({
    appId: APP_A.appId,
    appSecret: APP_A.appSecret,
    region: 'lark',
    botId: bot.id,
    ownerOpenId: APP_A.ownerOpenId,
    botOpenId: APP_A.botOpenId,
    botName: APP_A.botName
  })
  await credStore.saveApp({
    appId: APP_B.appId,
    appSecret: APP_B.appSecret,
    region: 'lark',
    botId: bot.id,
    ownerOpenId: APP_B.ownerOpenId,
    botOpenId: APP_B.botOpenId,
    botName: APP_B.botName
  })

  const stateStore = new LarkStateStore(join(h.dir, 'lark-state.json'))
  const svc = new LarkHostService({
    userDataPath: h.dir,
    getBots: () => [bot],
    seam: () => h.seam,
    host: () => h.host,
    ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
    credentialStore: credStore,
    stateStore,
    replyJournal: () => h.replyJournal,
    isEnabled: () => true,
    domainOverride: server.baseUrl,
    now: h.getNow
  })
  active = svc
  await svc.start()
  cleanups.push(() => svc.stop())
  await server.waitForClient(APP_A.appId)
  await server.waitForClient(APP_B.appId)

  const pushOwnerDm = (app: typeof APP_A, messageId: string, text: string) =>
    server.pushEvent(app.appId, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: app.ownerOpenId }, sender_type: 'user' },
      message: {
        message_id: messageId,
        chat_id: app.chatId,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text })
      }
    })

  return { bot, h, server, credStore, stateStore, svc, pushOwnerDm }
}
