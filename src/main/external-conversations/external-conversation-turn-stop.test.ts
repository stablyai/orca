import { ExternalConversationSeam } from './external-conversation-seam'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { LocalTurnUi } from '../local-connectors/turn-ui'
import { LarkNativeProgress, stopTurn } from '../lark/lark-native-progress'
import type { LarkTurnContext } from '../lark/lark-status-cards'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
const cleanup: (() => void)[] = []
const key = { source: 'lark' as const, externalId: 'app:chat' }
function connection(current: QueuedMessageTestRig) {
  const link: ExternalConversationLink = {
    ...key,
    sessionId: SESSION,
    agent: 'codex',
    paneKey: 'pane',
    title: 'Fixture',
    place: 'chat',
    createdAt: 1
  }
  const folder = { id: 'fixture', externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: () => folder,
    updateFolderWorkspace: () => {}
  }
  const db = new OrchestrationDb(':memory:')
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {}
  })
  const target = vi
    .spyOn(seam, 'replyTarget')
    .mockReturnValue({ key, turnId: 42, worktreeId: 'folder:fixture', place: 'chat' })
  const host = {
    chat: {
      current: () => current.host,
      ensure: async () => current.host,
      onChanged: () => () => {}
    }
  }
  cleanup.push(() => {
    seam.dispose('connectors_disabled')
    db.close()
    vi.restoreAllMocks()
  })
  return { seam, host, target }
}
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  cleanup.splice(0).forEach((close) => close())
  await rig?.dispose()
  rig = undefined
})

it('stops only the live turn and automatically hands queued follow-ups over in order', async () => {
  rig = await createQueuedMessageTestRig()
  const current = rig
  const first = await current.workingSend()
  await current.settleAccepted(first, 'working')
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-working', ordinal: 1 },
    {
      kind: 'turn',
      turnId: 'turn-working',
      state: 'running',
      startedAt: 1800000000000,
      userItemId: `orca:${first}`
    },
    { turnScope: { kind: 'thread' } }
  )
  current.providerEvents().publish()
  await current.providerEvents().written?.()
  expect((await current.host.currentWork(SESSION))?.working()).toBe(true)
  const queued = await current.send('next request', 'queue-if-active').result
  const third = await current.send('last request', 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value) || !third.ok || !('queued' in third.value)) {
    throw new Error(JSON.stringify({ queued, third, drafts: await current.drafts() }))
  }
  const nextId = queued.value.queued.messageId
  const lastId = third.value.queued.messageId
  current.cancelTurn.mockImplementation(async () => {
    await current
      .journal()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'turn-working', ordinal: 1 },
        { kind: 'turn', turnId: 'turn-working', state: 'interrupted', userItemId: `orca:${first}` },
        { fence: 1, turnScope: { kind: 'thread' } }
      )
    return { cancelled: true, turnId: 'turn-working' }
  })
  const { seam, host, target } = connection(current)
  const lane = Promise.withResolvers<void>()
  const order: string[] = []
  const head = seam.queued(key, async () => {
    await lane.promise
    order.push('head')
  })
  const tail = seam.queued(key, async () => {
    order.push('tail')
  })
  const ui = new LocalTurnUi<LarkTurnContext>({ removeStatus: async () => {} })
  const progress = new LarkNativeProgress(
    {
      create: async () => ({ cotId: 'cot', messageId: 'bubble' }),
      append: async () => {},
      finish: async () => {},
      closed: () => {}
    },
    42,
    'chat'
  )
  const slot = await ui.open({
    accountId: 'app',
    externalId: key.externalId,
    deliveryId: 'first',
    meta: {
      appId: 'app',
      chatId: 'chat',
      botName: 'Fixture',
      isGroup: false,
      inboundMessageId: 'first',
      progress
    }
  })
  ui.bindTurnId(key.externalId, 42)
  const click = {
    appId: 'app',
    operatorOpenId: 'owner',
    openChatId: 'chat',
    openMessageId: 'bubble',
    actionTag: 'cot_stop',
    actionValue: { cot_id: 'cot' }
  }
  progress.update('Working')
  await eventually(() => expect(progress.matches(click)).toBe(true))
  expect(await stopTurn(ui, click, { seam: () => seam, host: () => host })).toBe(true)
  await eventually(async () =>
    expect((await current.handoff(nextId))?.clientMessageId).toBeDefined()
  )
  expect(await current.handoff(lastId)).toBeUndefined()
  const next = await current.handoffId(nextId)
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-next', ordinal: 1 },
    {
      kind: 'turn',
      turnId: 'turn-next',
      state: 'running',
      startedAt: 1800000001000,
      userItemId: `orca:${next}`
    },
    { turnScope: { kind: 'thread' } }
  )
  current.providerEvents().publish()
  await current.providerEvents().written?.()
  await current.settleAccepted(next, 'next')
  expect((await current.host.currentWork(SESSION))?.working()).toBe(true)
  target.mockReturnValue({ key, turnId: 43, worktreeId: 'folder:fixture', place: 'chat' })
  slot.turnId = 43
  expect(await stopTurn(ui, click, { seam: () => seam, host: () => host })).toBe(false)
  expect(await seam.cancel(host, key, 'expired', 42, 'current-turn')).toEqual({
    outcome: 'refused',
    reason: 'turn_not_running'
  })
  expect((await current.host.currentWork(SESSION))?.activeTurnId()).toBe('turn-next')
  expect(await current.handoff(lastId)).toBeUndefined()
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-next', ordinal: 1 },
    {
      kind: 'turn',
      turnId: 'turn-next',
      state: 'completed',
      outcome: 'success',
      userItemId: `orca:${next}`
    },
    { turnScope: { kind: 'thread' } }
  )
  current.providerEvents().publish()
  await current.providerEvents().written?.()
  await eventually(async () =>
    expect((await current.handoff(lastId))?.clientMessageId).toBeDefined()
  )
  expect(await current.queuePause()).toBeNull()
  lane.resolve()
  expect(await head).toEqual({ outcome: 'accepted' })
  expect(await tail).toEqual({ outcome: 'accepted' })
  expect(order).toEqual(['head', 'tail'])
})

it('keeps the default conversation Stop cancelling queued work and pausing native follow-ups', async () => {
  rig = await createQueuedMessageTestRig()
  const current = rig
  await current.workingSend()
  const queued = await current.send('legacy queued request', 'queue-if-active').result
  expect(queued).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  const { seam, host } = connection(current)
  const head = seam.queued(
    key,
    (signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
  )
  const tail = seam.queued(key)
  await Promise.resolve()
  expect(await seam.cancel(host, key, 'legacy-stop')).toEqual({ outcome: 'accepted' })
  expect(await head).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
  expect(await tail).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
  expect(await current.queuePause()).not.toBeNull()
})
