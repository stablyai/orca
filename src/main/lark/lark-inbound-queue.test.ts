import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const app = {
  appId: 'cli_a1b2c3d4e5f60001',
  appSecret: 'test',
  botId: 'scout',
  botName: 'Scout',
  botOpenId: 'bot',
  ownerOpenId: 'owner',
  region: 'lark' as const,
  updatedAt: '2026-01-01T00:00:00.000Z'
}

function message(
  messageId: string,
  overrides: Partial<LarkInboundMessageEvent> = {}
): LarkInboundMessageEvent {
  return {
    appId: app.appId,
    senderOpenId: 'owner',
    senderType: 'user',
    chatType: 'group',
    chatId: 'group',
    rootId: 'original',
    threadId: 'omt_A',
    mentions: [],
    messageId,
    msgType: 'text',
    content: JSON.stringify({ text: messageId }),
    ...overrides
  }
}

const mention = [{ key: '@bot', openId: 'bot' }]
const image = { msgType: 'image', content: '{"image_key":"img"}' }
const dm = { chatType: 'p2p', chatId: 'dm', rootId: undefined, threadId: undefined }

function gate() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  return {
    entered: entered.promise,
    release: release.resolve,
    fail: release.reject,
    wait: () => {
      entered.resolve()
      return release.promise
    }
  }
}

async function setup(deliver?: (id: string) => Promise<Delivery>) {
  const dir = mkdtempSync(join(tmpdir(), 'lark-inbound-'))
  const server = new FakeLarkServer()
  const resources = new Map<string, Buffer>()
  const messages: Record<string, unknown> = {}
  server.registerApp({ ...app, resources, messages })
  await server.start()
  const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
  vi.spyOn(attachments, 'getAgentSessionAttachmentStore').mockReturnValue(store)
  const deliveries: { id: string; context: string[] }[] = []
  const prompts: string[] = []
  const start: ExternalConversationSeam['start'] = async (_host, conversation, id, input) => {
    prompts.push(input.prompt)
    deliveries.push({
      id,
      context:
        input.asker?.context.flatMap((line) => (line.kind === 'no_access' ? [line.text] : [])) ?? []
    })
    return { conversation, initial: deliver ? await deliver(id) : { outcome: 'accepted' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge starts each delivery on this unlinked test seam.
  const seam = {
    watch: () => () => {},
    linkedChat: () => null,
    start,
    cancel: async () => ({ outcome: 'refused', reason: 'turn_not_running' })
  } as unknown as ExternalConversationSeam
  const bot = makeTestBot({ id: app.botId, name: app.botName })
  const deps = {
    userDataPath: dir,
    domainOverride: server.baseUrl,
    seam: () => seam,
    host: () => ({}),
    getBots: () => [bot],
    isEnabled: () => true
  }
  const service = new LarkHostService(deps)
  onTestFinished(async () => {
    service.stop()
    await service.stateStore.flush()
    vi.restoreAllMocks()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await service.stateStore.load()
  await service.connectApp(app)
  await server.waitForClient(app.appId)
  const route = (event: LarkInboundMessageEvent) => service.router.handleMessage(event)
  const stop = (container: string, openChatId: string) =>
    service.router.handleCardAction({
      appId: app.appId,
      operatorOpenId: 'owner',
      openChatId,
      openMessageId: 'status',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(app.appId, container) }
    })
  const pauseSave = (id: string) => {
    const saving = gate()
    resources.set(`${id}/resources/img?type=image`, Buffer.from('photo'))
    const save = store.storeFile.bind(store)
    vi.spyOn(store, 'storeFile').mockImplementationOnce(async (...args) => {
      const path = await save(...args)
      await saving.wait()
      return path
    })
    return saving
  }
  return { service, route, stop, deliveries, pauseSave, messages, resources, bot, prompts }
}

it('Stop discards the active attachment and queued DM without blocking a fresh turn', async () => {
  const { route, stop, deliveries, pauseSave } = await setup()
  const saving = pauseSave('photo')
  const photo = route(message('photo', { ...dm, ...image }))
  await saving.entered
  const follow = route(message('follow', dm))
  const other = route(message('other', { ...dm, chatId: 'other' }))
  const result = await stop('dm', 'dm')
  saving.release()
  await Promise.all([photo, follow, other])
  await route(message('fresh', dm))
  expect(deliveries.map((d) => d.id)).toEqual(['other', 'fresh'])
  expect(result.toast?.content).toBe('Stopping…')
})

it.each(['A', 'omt_A'])(
  'Stop via %s cancels a quoted request and followers while its initial card is being patched',
  async (id) => {
    const { service, route, stop, deliveries } = await setup()
    const client = service.getRestClient(app.appId)!
    const patching = gate()
    vi.spyOn(client, 'patchCardMessage').mockImplementationOnce(patching.wait)
    const first = route(
      message('A', { mentions: mention, parentId: 'original', threadId: undefined })
    )
    await patching.entered
    const follow = route(message('follow', { rootId: 'A' }))
    await stop(id, 'group')
    patching.release()
    await Promise.all([first, follow])
    await route(message('fresh', { rootId: 'A' }))
    expect(deliveries.map((d) => d.id)).toEqual(['fresh'])
  }
)

it('keeps the first follow-up and its context ahead of messages arriving after thread registration', async () => {
  const { route, deliveries, pauseSave } = await setup()
  const saving = pauseSave('B')
  const first = route(message('A', { mentions: mention }))
  const context = route(message('T', { senderOpenId: 'teammate' }))
  const photo = route(message('B', image))
  await saving.entered
  const follow = route(message('C'))
  await route(message('independent', dm))
  saving.release()
  await Promise.all([first, context, photo, follow])
  expect(deliveries.filter((d) => d.id !== 'independent')).toEqual([
    { id: 'A', context: [] },
    { id: 'B', context: ['T'] },
    { id: 'C', context: [] }
  ])
})

it('reserves context once across client replacement and leaves the new batch untouched', async () => {
  const sent = gate()
  const { service, route, deliveries } = await setup(async (id) => {
    if (id === 'A') {
      await sent.wait()
    }
    return { outcome: 'accepted' }
  })
  service.stateStore.upsertThread({
    appId: app.appId,
    botId: app.botId,
    threadId: 'omt_A',
    rootMessageId: 'original',
    chatId: 'group'
  })
  await route(message('T', { senderOpenId: 'teammate' }))
  const first = route(message('A'))
  await sent.entered
  const stale = route(message('stale'))
  await service.connectApp(app)
  await route(message('new', { senderOpenId: 'teammate' }))
  sent.release()
  await Promise.all([first, stale])
  await route(message('C'))
  expect(deliveries).toEqual([
    { id: 'A', context: ['T'] },
    { id: 'C', context: ['new'] }
  ])
})

it('drops a queued instruction when Stop races a running delivery', async () => {
  const sent = gate()
  const { route, stop, deliveries } = await setup(async (id) => {
    if (id === 'A') {
      await sent.wait()
      return { outcome: 'refused', reason: 'conversation_cancelled' }
    }
    return { outcome: 'accepted' }
  })
  const first = route(message('A', dm))
  await sent.entered
  const queued = route(message('queued', dm))
  await stop('dm', 'dm')
  sent.release()
  await Promise.all([first, queued])
  await route(message('fresh', dm))
  expect(deliveries.map((d) => d.id)).toEqual(['A', 'fresh'])
})

it('returns a refused batch to the next delivery on the same connection', async () => {
  const { route, deliveries } = await setup(async (id) =>
    id === 'B' ? { outcome: 'refused', reason: 'agent_not_reachable' } : { outcome: 'accepted' }
  )
  await route(message('A', { mentions: mention }))
  await route(message('T', { senderOpenId: 'teammate' }))
  await route(message('B'))
  await route(message('C'))
  expect(deliveries.at(-1)).toEqual({ id: 'C', context: ['T'] })
})

it.each([false, true])(
  'does not stop another group request quoting the same parent (parent in same batch: %s)',
  async (sameBatch) => {
    const sent = gate()
    const { route, stop, deliveries } = await setup(async (id) => {
      if (id === 'A') {
        await sent.wait()
      }
      return { outcome: 'accepted' }
    })
    const quote = { mentions: mention, threadId: undefined, parentId: 'original' }
    const parent = sameBatch
      ? route(message('original', { ...image, threadId: undefined, rootId: undefined }))
      : undefined
    const first = route(message('A', quote))
    await sent.entered
    const follow = route(message('follow', { rootId: 'A' }))
    const other = route(message('other', quote))
    await stop('omt_A', 'group')
    sent.release()
    await Promise.all([parent, first, follow, other])
    expect(deliveries.map((d) => d.id)).toEqual(['A', 'other'])
  }
)

it.each(['before', 'after'])(
  'keeps a separate quote arriving %s an opening post fails to save when the first quote is stopped',
  async (arrival) => {
    const sent = gate()
    const { service, route, stop, deliveries, pauseSave, messages } = await setup(async (id) => {
      if (id === 'A') {
        await sent.wait()
      }
      return { outcome: 'accepted' }
    })
    const saving = pauseSave('original')
    const content = JSON.stringify({
      content: [
        [
          { tag: 'at', user_id: '@bot' },
          { tag: 'img', image_key: 'img' }
        ]
      ]
    })
    messages.original = {
      message_id: 'original',
      chat_id: 'group',
      deleted: false,
      msg_type: 'post',
      body: { content },
      sender: { id: 'owner', id_type: 'open_id', sender_type: 'user' }
    }
    const parent = route(
      message('original', {
        mentions: mention,
        threadId: undefined,
        rootId: undefined,
        msgType: 'post',
        content
      })
    )
    await saving.entered
    const quote = { mentions: mention, threadId: undefined, parentId: 'original' }
    const first = route(message('A', quote))
    const early = arrival === 'before' ? route(message('other', quote)) : undefined
    saving.fail(new Error('storage unavailable'))
    await sent.entered
    expect(service.stateStore.findThread(app.appId, { rootMessageId: 'original' })).toBeNull()
    const other = early ?? route(message('other', quote))
    const follow = route(message('follow', { rootId: 'A', threadId: undefined }))
    await stop('omt_A', 'group')
    sent.release()
    await Promise.all([parent, first, other, follow])
    expect(deliveries.map((d) => d.id).sort()).toEqual(['A', 'other'])
  }
)

it('does not cancel a quote of a pending mention that became a reply instead of a root', async () => {
  const sent = gate()
  const { route, stop, deliveries } = await setup(async (id) => {
    if (id === 'original') {
      await sent.wait()
    }
    return { outcome: 'accepted' }
  })
  const group = { mentions: mention, threadId: undefined }
  const parent = route(message('original', { ...group, rootId: undefined }))
  const reply = route(message('A', group))
  const quote = route(message('other', { ...group, rootId: 'A', parentId: 'A' }))
  await sent.entered
  await stop('omt_original', 'group')
  sent.release()
  await Promise.all([parent, reply, quote])
  expect(deliveries.map((d) => d.id)).toEqual(['original', 'other'])
})

it('keeps a stopped status card for a later recall when its first delete fails', async () => {
  const { service, route, stop } = await setup()
  const client = service.getRestClient(app.appId)!
  const patching = gate()
  vi.spyOn(client, 'patchCardMessage').mockImplementationOnce(patching.wait)
  vi.spyOn(client, 'deleteMessage').mockRejectedValueOnce(new Error('network down'))
  const first = route(message('A', { mentions: mention, rootId: undefined, threadId: undefined }))
  await patching.entered
  await stop('A', 'group')
  patching.release()
  await first
  expect(service.stateStore.listPendingStatusCards(app.appId)).toHaveLength(1)
})

it('omits a quoted file whose author loses access while the status card is posted', async () => {
  const { service, route, deliveries, prompts, messages, resources, bot } = await setup()
  bot.members = [{ id: 'sam', name: 'Sam', source: 'lark', workspaceId: app.appId }]
  messages.original = {
    message_id: 'original',
    chat_id: 'group',
    deleted: false,
    msg_type: 'file',
    sender: { id: 'sam', id_type: 'open_id', sender_type: 'user' },
    body: { content: '{"file_key":"doc","file_name":"notes.txt"}' }
  }
  resources.set('original/resources/doc?type=file', Buffer.from('notes'))
  const client = service.getRestClient(app.appId)!
  const patching = gate()
  vi.spyOn(client, 'patchCardMessage').mockImplementationOnce(patching.wait)
  const first = route(
    message('A', { mentions: mention, parentId: 'original', threadId: undefined })
  )
  await patching.entered
  bot.members = []
  patching.release()
  await first
  expect(deliveries.map((d) => d.id)).toEqual(['A'])
  expect(prompts).toEqual(['A'])
})
