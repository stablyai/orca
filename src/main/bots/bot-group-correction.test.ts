import { expect, test } from 'vitest'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { buildBotGroupThreadForest } from '../../shared/bots/bot-group'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { finishRouter, ROOM, SCOUT, setup } from './bot-group-routing.test-fixture'
import { correct, requestFor, startTurn } from './bot-group-correction.test-fixture'
import { setupPairedRouting } from './bot-group-routing-peer.test-fixture'
import { isGroupTurnStopped } from './bot-group-stopped-turn'

test('moves and splits the requested message by owner turn, keeping descendants and the causal stop', async () => {
  const host = await setup()
  const older = host.topic('older', 'Release topic')
  const source = host.groups.store.append({
    id: 'source',
    groupId: ROOM,
    text: 'Sign the build',
    images: [{ path: '/release/signed.png', name: 'signed.png', bytes: 100 }],
    turns: [],
    author: { kind: 'owner' },
    createdAt: 1,
    rootRequestId: 'original',
    rootSequence: 1
  })
  const child = host.groups.store.append({
    id: 'child',
    groupId: ROOM,
    text: 'Sign the manifest too',
    turns: [],
    author: { kind: 'owner' },
    createdAt: 2,
    displayPlacement: { kind: 'attach', messageId: source.id }
  })
  const move = await host.send('@Writer Move message source under the release topic.')
  const running = await startTurn(host, move.turns[0].operationId)
  expect(running.send.body.blocks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('bot group correct') })
    ])
  )
  expect(await correct(host, move)).toMatchObject({
    ok: true,
    result: {
      kind: 'move',
      messageId: source.id,
      displayPlacement: { kind: 'attach', messageId: older.id }
    }
  })
  expect(host.groups.store.message(source.id)).toEqual({
    ...source,
    displayPlacement: { kind: 'attach', messageId: older.id }
  })
  expect(host.groups.store.message(child.id)).toEqual(child)
  const forest = buildBotGroupThreadForest(host.groups.store.roomMessages(ROOM, undefined), [])
  expect(forest.find((root) => root.id === older.id)?.children[0]).toMatchObject({
    id: source.id,
    children: [{ id: child.id }]
  })
  expect(isGroupTurnStopped(host.groups, move, move.turns[0])).toBe(false)
  await finishRouter(host, running, 'I moved the message.')
  const split = await host.send('@Writer Split that into a new topic.', {
    displayPlacement: { kind: 'attach', messageId: source.id }
  })
  await startTurn(host, split.turns[0].operationId)
  expect(await correct(host, split)).toMatchObject({
    ok: true,
    result: { kind: 'split', displayPlacement: { kind: 'root' } }
  })
  await eventually(() => expect(host.groups.deliveries.size).toBe(0))
  host.restart()
  expect(host.groups.store.message(source.id)).toEqual({
    ...source,
    displayPlacement: { kind: 'root' }
  })
  expect(host.groups.store.message(child.id)).toEqual(child)
  expect(host.groups.store.roomMessages(ROOM, undefined, 2, split.sequence)).toHaveLength(2)
})

test('checks caller, current turn, room and immutable owner intent before touching SQLite', async () => {
  const host = await setup()
  const target = host.topic('older', 'Release topic')
  const source = host.topic('source', 'Signing')
  const owner = await host.send('@Writer Move message source under the release topic.')
  const running = await startTurn(host, owner.turns[0].operationId)
  const input = requestFor(host, owner)
  const before = host.groups.store.roomMessages(ROOM, undefined)
  const asAgent = { caller: LOCAL_CLI_RPC_CALLER }
  for (const values of [
    { ...input, sessionProof: 'invalid' },
    { ...input, ownerMessageId: source.id },
    { ...input, targetMessageId: target.id },
    { ...input, groupId: 'other-room' },
    { ...input, threadId: 'other-thread' },
    { ...input, sessionId: SCOUT }
  ]) {
    expect(await host.call('correct', values, asAgent)).toMatchObject({ ok: false })
  }
  expect(await host.call('correct', input)).toMatchObject({ ok: false })
  expect(
    await host.call('correct', input, {
      ...asAgent,
      callerScope: { kind: 'bot-share', botId: 'writer', accountId: 'guest', workspaceTier: true }
    })
  ).toMatchObject({ ok: false })
  expect(host.groups.store.roomMessages(ROOM, undefined)).toEqual(before)
  await finishRouter(host, running, 'Ready.')
  expect(await correct(host, owner)).toMatchObject({ ok: false })
  expect(host.groups.store.message(source.id)).toEqual(source)
})

test.each([
  ['Move that message', true],
  ['Documentation says:\n> Move message source under the release topic.', false],
  ['`Move message source under the release topic.`', false],
  ['"Move message source under the release topic."', false],
  ['Discuss whether to move message source under the release topic.', false],
  ['Move message source under message source.', false],
  ['Move message source under message child.', false],
  ['Move message source under message missing.', false],
  ['Move message source under message other.', false],
  ['Move message source under message older on turn missing-turn.', false],
  ['Have Scout take over the release topic.', false],
  ['Have Former Member take over the release topic.', false]
])('checks owner request %s without unintended changes', async (text, ambiguous) => {
  const host = await setup()
  host.topic('older', 'Release topic')
  const source = host.topic('source', 'Signing')
  host.groups.store.append({
    ...source,
    id: 'child',
    displayPlacement: { kind: 'attach', messageId: source.id }
  })
  host.topic('other', 'Other topic', 'other-room')
  host.paused.add('scout')
  const owner = await host.send(`@Writer ${text}`)
  await startTurn(host, owner.turns[0].operationId)
  const before = host.groups.store.roomMessages(ROOM, undefined)
  expect(await correct(host, owner)).toMatchObject(
    ambiguous
      ? { ok: true, result: { kind: 'clarify', question: expect.stringContaining('?') } }
      : { ok: false }
  )
  expect(host.groups.store.roomMessages(ROOM, undefined)).toEqual(before)
})

test('answers with real running state and admits a separate local takeover only once across reopen', async () => {
  const host = await setup()
  const topic = await host.send('@Scout Release topic')
  const scout = await startTurn(host, topic.turns[0].operationId)
  const runningOwner = await host.send(`@Writer Have Scout take over message ${topic.id}`)
  const writer = await startTurn(host, runningOwner.turns[0].operationId)
  expect(await correct(host, runningOwner)).toMatchObject({
    ok: true,
    result: { kind: 'takeover', running: [{ botId: 'scout', state: 'running' }] }
  })
  expect(host.groups.store.roomMessages(ROOM, undefined)).toHaveLength(2)
  await finishRouter(host, scout, 'Signed.')
  await finishRouter(host, writer, 'Scout is working on it.')
  const owner = await host.send(`@Writer Have Scout take over message ${topic.id}`)
  await startTurn(host, owner.turns[0].operationId)
  const result = await correct(host, owner)
  expect(result).toMatchObject({
    ok: true,
    result: { kind: 'takeover', invitationId: expect.any(String) }
  })
  const invitation = host.groups.store.roomMessages(ROOM, undefined).at(-1)!
  await host.waitForDelivery(invitation.turns[0].operationId)
  await eventually(() => expect(host.groups.deliveries.size).toBe(0))
  host.restart()
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { invitationId: invitation.id }
  })
  expect(host.groups.store.message(invitation.id)).toMatchObject({
    rootRequestId: owner.id,
    rootSequence: owner.sequence,
    displayPlacement: { kind: 'attach', messageId: topic.id }
  })
  expect(invitation.text).not.toContain(topic.text)
  expect(
    host.deliveries.filter(
      ({ clientMessageId }) => clientMessageId === invitation.turns[0].operationId
    )
  ).toHaveLength(1)
})

test('reuses the same invitation and remote ask when its acknowledgement is lost across restart', async () => {
  const { host, remoteDb, peerRequests, firstReceived, replyFirst, homeId } =
    await setupPairedRouting()
  const topic = host.topic('release-topic', 'Release topic')
  host.groups.store.update({ ...topic, remoteAsks: [] })
  const owner = await host.send('@Writer Have Peer take over the release topic.', {
    displayPlacement: { kind: 'root' }
  })
  await startTurn(host, owner.turns[0].operationId)
  const result = await correct(host, owner)
  expect(result).toMatchObject({
    ok: true,
    result: { kind: 'takeover', invitationId: expect.any(String) }
  })
  await firstReceived.promise
  const invitation = host.groups.store.roomMessages(ROOM, undefined).at(-1)!
  const [ask] = invitation.remoteAsks ?? []
  expect(invitation.displayPlacement).toEqual({ kind: 'attach', messageId: topic.id })
  expect(remoteDb.getMessageById(ask.requestId)?.to_handle).toBe(`orca_session_id:${homeId}`)
  await eventually(() => expect(host.groups.deliveries.size).toBe(0))
  host.restart()
  await host.settle(invitation.id)
  replyFirst.resolve()
  expect(await correct(host, owner)).toMatchObject({
    ok: true,
    result: { invitationId: invitation.id }
  })
  expect(peerRequests).toHaveLength(2)
  expect(peerRequests[1]).toEqual(peerRequests[0])
  expect(remoteDb.getInbox(10).filter(({ id }) => id === ask.requestId)).toHaveLength(1)
})

test('cannot turn a paired agent send into authentic owner authorization', async () => {
  const host = await setup()
  const source = host.topic('source', 'Signing')
  host.topic('older', 'Release topic')
  const caller = {
    kind: 'paired-device' as const,
    deviceId: 'test-paired-agent',
    agent: true as const
  }
  expect(
    await host.call(
      'send',
      {
        groupId: ROOM,
        revision: 1,
        messageId: '761e0dd5-8211-4441-afa1-6663b277a556',
        text: '@Writer Move message source under the release topic.'
      },
      { caller }
    )
  ).toMatchObject({ ok: true })
  const pretendOwner = host.groups.store.message('761e0dd5-8211-4441-afa1-6663b277a556')!
  expect(pretendOwner.ownerInput).toBeUndefined()
  await startTurn(host, pretendOwner.turns[0].operationId)
  expect(await host.call('correct', requestFor(host, pretendOwner), { caller })).toMatchObject({
    ok: false
  })
  expect(host.groups.store.message(source.id)).toEqual(source)
})
