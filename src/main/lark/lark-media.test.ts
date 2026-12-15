import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { prepareLarkMessage } from './lark-media'
import { LarkRestClient } from './lark-rest-client'

const app = {
  appId: 'cli_a1b2c3d4e5f60001',
  appSecret: 'test',
  botOpenId: 'ou_bot_scout',
  botName: 'Scout'
}

it('keeps time for a new DM file when the optional quote lookup is rate limited', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lark-media-'))
  const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
  vi.spyOn(attachments, 'getAgentSessionAttachmentStore').mockReturnValue(store)
  const budgets: AbortController[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const budget = new AbortController()
    budgets.push(budget)
    return budget.signal
  })
  const server = new FakeLarkServer()
  const resourceReads: string[] = []
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const resources = new Map([['photo/resources/img?type=image', gif]])
  server.registerApp({ ...app, resources, resourceReads })
  await server.start()
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const client = new LarkRestClient({
    ...app,
    region: 'feishu',
    baseUrl: server.baseUrl,
    fetchImpl: async (url, init) =>
      String(url).includes('/messages/parent?')
        ? new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'x-ogw-ratelimit-reset': '30' }
          })
        : fetch(url, init),
    // The first budget created runs out while the lookup waits for its rate-limit reset.
    sleep: () => {
      budgets[0]?.abort(new DOMException('budget spent', 'TimeoutError'))
      return new Promise(() => {})
    }
  })
  const notices: string[] = []
  const message = await prepareLarkMessage({
    event: {
      appId: app.appId,
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      chatType: 'p2p',
      chatId: 'dm',
      mentions: [],
      messageId: 'photo',
      parentId: 'parent',
      msgType: 'image',
      content: '{"image_key":"img"}'
    },
    text: null,
    client,
    parentId: 'parent',
    authorized: () => true,
    notify: (text) => void notices.push(text),
    ensureChat: undefined,
    signal: new AbortController().signal
  })
  expect(resourceReads).toEqual(['photo/resources/img?type=image'])
  expect(message?.text).toMatch(/^\[image: [^\n]+\]$/)
  expect(notices).toEqual([])
})
