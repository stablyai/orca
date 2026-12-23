import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkChatActions } from './lark-actions'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_react_app'
const MESSAGE_REF = `lark:${APP_ID}:oc_group_1::om_1`

const servers: FakeLarkServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

/** `orca lark react` over the real REST client; the server refuses names Feishu does not list. */
async function react(emoji: string) {
  const server = new FakeLarkServer()
  servers.push(server)
  const app = { appId: APP_ID, appSecret: 'test-secret', botOpenId: 'ou_bot', botName: 'Scout' }
  server.registerApp(app)
  await server.start()
  const client = new LarkRestClient({ ...app, region: 'feishu', baseUrl: server.baseUrl })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Bot fields larkChatActions reads.
  const bot = {
    id: 'bot-1',
    name: 'Scout',
    larkApps: [{ appId: APP_ID, region: 'feishu', botName: 'Scout' }]
  } as unknown as Bot
  const larkHost = {
    stateStore: new LarkStateStore(':memory:'),
    getRestClient: () => client,
    listAppStates: async () => [{ appId: APP_ID, botOpenId: 'ou_bot', groupMsgStatus: 'active' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime fields larkChatActions reads.
  const context = {
    bot,
    runtime: { larkHost },
    wakingTarget: null
  } as unknown as LocalActionContext
  const response = await larkChatActions.act(
    { verb: 'react', ref: MESSAGE_REF, args: { emoji } },
    context
  )
  return { response, added: server.reactions.map((reaction) => reaction.emojiType) }
}

describe('orca lark react emoji', () => {
  it.each([
    ['👎', 'ThumbsDown'],
    [':-1:', 'ThumbsDown'],
    ['🔥', 'Fire'],
    [':fire:', 'Fire'],
    ['💯', 'Hundred'],
    [':100:', 'Hundred']
  ])('adds %s as %s', async (emoji, emojiType) => {
    const { response, added } = await react(emoji)
    expect(response).toMatchObject({ ok: true })
    expect(added).toEqual([emojiType])
  })

  it('says to pick another emoji when Feishu has no such reaction', async () => {
    const { response, added } = await react('🚀')
    expect(response).toMatchObject({ ok: false, refusal: 'invalid_args' })
    expect(added).toEqual([])
  })
})
