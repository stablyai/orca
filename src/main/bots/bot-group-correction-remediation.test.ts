import { expect, onTestFinished, test, vi } from 'vitest'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { correct, startTurn } from './bot-group-correction.test-fixture'
import { setupPairedRouting } from './bot-group-routing-peer.test-fixture'
import { finishRouter, ROOM, SCOUT, setup } from './bot-group-routing.test-fixture'
import { remoteVisibleHistory } from './bot-group-remote-question'
import type { BotGroupRemoteAsk } from '../../shared/bots/bot-group-schema'

test('moves the previous message under a title quoted in a direct owner request', async () => {
  const host = await setup()
  const title = host.topic('checklist', 'Release checklist under review')
  const previous = host.topic('previous', 'Sign the build')
  const owner = await host.send(
    '@Writer Move the previous message under "Release checklist under review".'
  )
  await startTurn(host, owner.turns[0].operationId)
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { kind: 'move', messageId: previous.id }
  })
  expect(host.groups.store.message(previous.id)?.displayPlacement).toEqual({
    kind: 'attach',
    messageId: title.id
  })
})

test('moves two explicit references without scanning the room history', async () => {
  const host = await setup()
  const source = host.topic('source')
  const target = host.topic('target')
  const owner = await host.send('@Writer Move message source under message target.')
  await startTurn(host, owner.turns[0].operationId)
  const { store } = host.groups
  const messagePage = store.roomMessages.bind(store)
  const read = vi.spyOn(store, 'roomMessages').mockImplementation((...args) => {
    if (args[2] === Number.MAX_SAFE_INTEGER) {
      throw new Error('Explicit IDs do not need an unbounded room read')
    }
    return messagePage(...args)
  })
  try {
    expect(await correct(host, owner)).toMatchObject({
      ok: true,
      result: { kind: 'move', messageId: source.id }
    })
  } finally {
    read.mockRestore()
  }
  expect(store.message(source.id)?.displayPlacement).toEqual({
    kind: 'attach',
    messageId: target.id
  })
})

test('asks about the whole post before splitting from a single turn in a multi-turn post', async () => {
  const host = await setup()
  const source = await host.send('@Scout @Router Compare the release notes')
  const owner = await host.send('@Writer Split this into a new topic.', {
    displayPlacement: {
      kind: 'attach',
      messageId: source.id,
      operationId: source.turns[1].operationId
    }
  })
  const firstRequest = await startTurn(host, owner.turns[0].operationId)
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { kind: 'clarify', question: expect.stringContaining('whole post') }
  })
  expect(host.groups.store.message(source.id)).toEqual(source)
  await finishRouter(host, firstRequest, 'Which post should be moved?')
  const confirmation = await host.send('@Writer Split this into a new topic.', {
    displayPlacement: { kind: 'attach', messageId: source.id }
  })
  await startTurn(host, confirmation.turns[0].operationId)
  expect(await correct(host, confirmation)).toMatchObject({
    ok: true,
    result: { kind: 'split', messageId: source.id, displayPlacement: { kind: 'root' } }
  })
})

test('invites the current correction member when its correction is the only active turn', async () => {
  const host = await setup()
  const topic = host.topic('release')
  const owner = await host.send('@Scout Have Scout take over this topic.', {
    displayPlacement: { kind: 'attach', messageId: topic.id }
  })
  await startTurn(host, owner.turns[0].operationId)
  expect(await correct(host, owner, SCOUT)).toMatchObject({
    ok: true,
    result: { kind: 'takeover', running: [], invitationId: expect.any(String) }
  })
})

test('allows a takeover on a specific turn while another member branch has active work', async () => {
  const host = await setup()
  const topic = await host.send('@Scout @Router Compare notes')
  const [first, second] = topic.turns
  await finishRouter(host, await startTurn(host, first.operationId), 'Ready.')
  const sibling = await host.send('@Scout Review the first set of notes', {
    displayPlacement: { kind: 'attach', messageId: topic.id, operationId: first.operationId }
  })
  await startTurn(host, sibling.turns[0].operationId)
  const owner = await host.send(
    `@Writer Have Scout take over message ${topic.id} on turn ${second.operationId}.`
  )
  await startTurn(host, owner.turns[0].operationId)
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { kind: 'takeover', invitationId: expect.any(String) }
  })
  expect(host.groups.store.roomMessages(ROOM, undefined).at(-1)?.displayPlacement).toEqual({
    kind: 'attach',
    messageId: topic.id,
    operationId: second.operationId
  })
})

async function pairedTakeover({ visible = true, includeLocalOnly = false } = {}) {
  const fixture = await setupPairedRouting()
  fixture.replyFirst.resolve()
  const { host } = fixture
  const topic = host.topic('release', 'Shared release checklist')
  const seat = host.groups.store.get(ROOM).remoteMembers![0]
  if (visible) {
    host.groups.store.update({ ...topic, remoteAsks: [] })
  }
  const localOnly = includeLocalOnly ? host.topic('unshared', 'Local-only sample note') : undefined
  const owner = await host.send('@Writer Have Peer take over message release.', {
    displayPlacement: { kind: 'root' }
  })
  await startTurn(host, owner.turns[0].operationId)
  return { ...fixture, topic, owner, seat, localOnly }
}

test.each([true, false])(
  'checks the full current paired seat for an existing invitation (%s)',
  async (sameSeat) => {
    const { host, topic, owner, seat, firstReceived } = await pairedTakeover()
    const oldAsk: BotGroupRemoteAsk = { ...seat, requestId: 'existing', state: 'sent' }
    host.groups.store.update({ ...topic, remoteAsks: [oldAsk] })
    if (!sameSeat) {
      const room = host.groups.store.get(ROOM)
      host.groups.store.put({
        ...room,
        revision: room.revision + 1,
        remoteMembers: [{ ...seat, joinedAfter: topic.sequence }]
      })
    }
    const response = await correct(host, owner)
    if (sameSeat) {
      expect(response).toMatchObject({
        ok: true,
        result: {
          kind: 'takeover',
          remoteDeliveries: [{ messageId: topic.id, state: 'sent' }]
        }
      })
      expect(host.groups.store.roomMessages(ROOM, undefined)).toHaveLength(2)
    } else {
      expect(response).toMatchObject({
        ok: true,
        result: {
          kind: 'takeover',
          remoteDeliveries: [],
          invitationId: expect.any(String)
        }
      })
      await firstReceived.promise
    }
  }
)

test('sees a remote answer that arrives while local activity is being read', async () => {
  const { host, topic, owner, seat, firstReceived } = await pairedTakeover()
  const ask: BotGroupRemoteAsk = { ...seat, requestId: 'existing', state: 'sent' }
  host.groups.store.update({ ...topic, remoteAsks: [ask] })
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onTestFinished(() => release.resolve())
  const { host: native } = host.rig
  const currentWork = native.currentWork.bind(native)
  const read = vi.spyOn(native, 'currentWork').mockImplementation(async (...args) => {
    if (args[0] === SCOUT) {
      reading.resolve()
      await release.promise
    }
    return currentWork(...args)
  })
  const pending = correct(host, owner)
  await reading.promise
  host.groups.store.update({
    ...topic,
    remoteAsks: [{ ...ask, reply: { kind: 'answer', text: 'Done' } }]
  })
  release.resolve()
  const response = await pending
  read.mockRestore()
  expect(response).toMatchObject({
    ok: true,
    result: {
      kind: 'takeover',
      remoteDeliveries: [],
      invitationId: expect.any(String)
    }
  })
  await firstReceived.promise
})

test('lets Stop make progress during a paired roster read and discards stale authorization', async () => {
  const { host, owner } = await pairedTakeover()
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onTestFinished(() => release.resolve())
  const { runtime } = host.groups
  const call = runtime.callOrchestrationWorkerServer.bind(runtime)
  const spy = vi
    .spyOn(runtime, 'callOrchestrationWorkerServer')
    .mockImplementation(async (...args) => {
      if (args[1] === 'bots.roster') {
        reading.resolve()
        await release.promise
      }
      return call(...args)
    })
  const pending = correct(host, owner)
  await reading.promise
  const stop = host.groups.stop(ROOM)
  try {
    await eventually(() => expect(host.groups.store.get(ROOM).revision).toBe(2))
  } finally {
    release.resolve()
    await stop
    await pending
    spy.mockRestore()
  }
  expect(await pending).toMatchObject({ ok: false })
  expect(
    host.groups.store.roomMessages(ROOM, undefined).some((message) => message.topicTakeover)
  ).toBe(false)
})

test('keeps a visible paired takeover minimal and omits a local-only post from every paired view', async () => {
  const { host, topic, owner, seat, localOnly, firstReceived, peerRequests } = await pairedTakeover(
    { includeLocalOnly: true }
  )
  const other = { ...seat, botId: 'other-peer', name: 'Other peer', chatSessionId: 'other-chat' }
  const room = host.groups.store.get(ROOM)
  host.groups.store.put({ ...room, revision: room.revision + 1, remoteMembers: [seat, other] })
  const response = await correct(host, owner)
  expect(response).toMatchObject({ ok: true, result: { invitationId: expect.any(String) } })
  await firstReceived.promise
  const messages = host.groups.store.roomMessages(ROOM, undefined)
  const invitation = messages.find((message) => message.topicTakeover)!
  expect(invitation.text).not.toContain(topic.text)
  expect(JSON.stringify(peerRequests)).toContain(topic.text)
  expect(JSON.stringify(peerRequests)).not.toContain(localOnly!.text)
  for (const peer of [seat, other]) {
    expect(remoteVisibleHistory(messages, peer).map(({ id }) => id)).not.toContain(localOnly!.id)
    expect(JSON.stringify(remoteVisibleHistory(messages, peer))).not.toContain(localOnly!.text)
  }
})

test('asks the owner to share context before inviting a paired member to an unshared message', async () => {
  const { host, owner, peerRequests } = await pairedTakeover({ visible: false })
  const before = host.groups.store.roomMessages(ROOM, undefined)
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { kind: 'clarify', question: expect.stringContaining('share the relevant context') }
  })
  expect(host.groups.store.roomMessages(ROOM, undefined)).toEqual(before)
  expect(peerRequests).toEqual([])
})
