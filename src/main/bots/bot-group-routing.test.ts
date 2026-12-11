import { expect, it, vi } from 'vitest'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { BOT_GROUP_ROUTER_TIMEOUT_MS } from './bot-group-router-turn'
import { assertLookAroundMayCall } from '../runtime/rpc/look-around-rpc-guard'
import {
  ROUTE_CONFIG,
  ROUTER,
  ROOM,
  SCOUT,
  WRITER,
  finishRouter,
  room,
  setup
} from './bot-group-routing.test-fixture'
import { setupPairedRouting } from './bot-group-routing-peer.test-fixture'

it('keeps legacy mention-only rooms and persists owner opt-in settings', async () => {
  const host = await setup()
  const post = await host.send('Anybody there?')
  expect(post.turns).toEqual([])
  expect(host.deliveries).toEqual([])
  expect(host.routedPrompts).toEqual([])
  expect(
    await host.call('update', {
      groupId: ROOM,
      revision: 1,
      autoRouting: { ...ROUTE_CONFIG, routerBotId: 'outside' }
    })
  ).toMatchObject({ ok: false })
  const enabled = await host.configure(ROUTE_CONFIG)
  expect(enabled.autoRouting).toEqual(ROUTE_CONFIG)
  host.restart()
  expect(host.groups.store.get(ROOM).autoRouting).toEqual(ROUTE_CONFIG)
})

it('preserves an explicit reply and multi-bot mentions without a router turn', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const target = host.topic('parent')
  const displayPlacement = { kind: 'attach', messageId: target.id }
  const post = await host.send('@Writer @Scout Share findings', { displayPlacement })
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId).toSorted()).toEqual([SCOUT, WRITER])
  )
  expect(post.displayPlacement).toEqual(displayPlacement)
  expect(post.turns.map(({ botId }) => botId)).toEqual(['writer', 'scout'])
  expect(host.routedPrompts).toEqual([])
})

it('requires a replacement router or disabled routing when removing the configured router', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const edit = { groupId: ROOM, revision: 1, botIds: ['writer', 'scout'] }
  expect(await host.call('update', edit)).toMatchObject({ ok: false })
  expect(host.groups.store.get(ROOM).autoRouting).toEqual(ROUTE_CONFIG)
  expect(host.groups.store.get(ROOM).members.map(({ botId }) => botId)).toContain('router')
})

it('allows a rename while the saved router is paused', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  host.paused.add('router')
  expect(
    await host.call('update', { groupId: ROOM, revision: 1, name: 'Ship room' })
  ).toMatchObject({
    ok: true,
    result: { group: { name: 'Ship room', autoRouting: ROUTE_CONFIG } }
  })
})

it('rejects multiple responders for an unmentioned owner post', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG, replyMode: { kind: 'all' } })
  const post = await host.send('Who can verify the build?')
  await finishRouter(
    host,
    await host.waitForRouter(),
    '{"topic":"new","recipientBotIds":["writer","scout"]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)?.turns).toEqual([])
  expect(host.deliveries).toEqual([])
})

it.each([40, 201])(
  'finds the newest exact older topics behind %i unrelated topics',
  async (count) => {
    const host = await setup({ autoRouting: ROUTE_CONFIG })
    for (let index = 1; index <= 9; index++) {
      host.topic(`matching-${index}`, 'Releasing PR #1')
    }
    for (let index = 0; index < count; index++) {
      host.topic(`unrelated-${index}`, 'Release from 2021')
    }
    const post = await host.send('What changed in PR # 1?')
    const router = await host.waitForRouter()
    await finishRouter(
      host,
      router,
      '{"topic":"attach","targetMessageId":"matching-9","recipientBotIds":[]}'
    )
    await host.settle(post.id)
    expect(host.groups.store.message(post.id)?.displayPlacement).toEqual({
      kind: 'attach',
      messageId: 'matching-9'
    })
    expect(host.routedPrompts[0]).not.toContain('"id":"matching-1"')
    for (let index = 2; index <= 9; index++) {
      expect(host.routedPrompts[0]).toContain(`"id":"matching-${index}"`)
    }
  }
)

it('leaves an exact older topic outside the search window out of the router prompt', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  host.topic('outside-window', 'Release PR #123')
  for (let index = 0; index < 2_000; index++) {
    host.topic(`unrelated-${index}`, 'Review the nightly build')
  }
  const post = await host.send('What changed in PR #123?')
  const router = await host.waitForRouter()
  await finishRouter(host, router, '{"topic":"new","recipientBotIds":[]}')
  await host.settle(post.id)
  expect(host.routedPrompts[0]).not.toContain('"id":"outside-window"')
})

it('classifies a topic without changing default recipients', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  const target = host.topic('topic')
  const message = await host.send('Did that finish?')
  expect(message.turns).toEqual([])
  const turn = await host.waitForRouter()
  expect(host.groups.store.message(message.id)?.text).toBe('Did that finish?')
  expect(host.deliveries).toEqual([])
  await finishRouter(
    host,
    turn,
    JSON.stringify({
      topic: 'attach',
      targetMessageId: target.id,
      recipientBotIds: ['scout']
    })
  )
  await host.settle(message.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.groups.store.message(message.id)).toMatchObject({
    displayPlacement: { kind: 'attach', messageId: target.id },
    turns: [{ botId: 'writer' }]
  })
})

it('does not match an identifier after a long gap followed by a non-number', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  host.topic('numbered', 'PR #1')
  for (let index = 0; index < 40; index++) {
    host.topic(`later-${index}`)
  }
  const post = await host.send(`PR${' '.repeat(16_000)}x`)
  await finishRouter(
    host,
    await host.waitForRouter(),
    '{"topic":"attach","targetMessageId":"numbered","recipientBotIds":[]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)?.displayPlacement).toBeUndefined()
})

it('selects exactly one local member and attaches to an identifier match older than the display page', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const older = host.topic('older', 'PR #63817 is shipping the toolbar')
  for (let index = 0; index < 42; index++) {
    host.topic(`topic-${index}`, 'A different release')
  }
  const text = 'Did the checks on PR 63817 finish?'
  const post = await host.send(text)
  expect(await host.send(text, { messageId: post.id })).toEqual(post)
  const turn = await host.waitForRouter()
  expect(host.routedPrompts).toHaveLength(1)
  expect(host.routedPrompts[0]).toContain('PR #63817 is shipping the toolbar')
  expect(host.routedPrompts[0]).toContain('Verifies release artifacts')
  expect(host.deliveries).toEqual([])
  host.groups.store.update(post)
  await finishRouter(
    host,
    turn,
    JSON.stringify({
      topic: 'attach',
      targetMessageId: older.id,
      recipientBotIds: ['writer']
    })
  )
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  const result = host.groups.store.message(post.id)!
  expect(result.displayPlacement).toEqual({ kind: 'attach', messageId: older.id })
  expect(result.rootRequestId).toBeUndefined()
  expect(result.rootSequence).toBeUndefined()
  await host.send(text, { messageId: post.id })
  await eventually(() =>
    expect(host.groups.activeRoutes.size + host.groups.deliveries.size).toBe(0)
  )
  host.restart()
  const replay = await host.send(text, { messageId: post.id })
  await eventually(() => expect(host.groups.activeRoutes.size).toBe(0))
  expect(replay).toEqual(result)
  expect(host.deliveries.map(({ clientMessageId }) => clientMessageId)).toEqual([
    result.turns[0].operationId
  ])
  expect(host.routedPrompts).toHaveLength(1)
})

it('allows an empty recipient selection while keeping an explicit display target', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG, replyMode: { kind: 'all' } })
  host.topic('target')
  const displayPlacement = { kind: 'attach', messageId: 'target' }
  const post = await host.send('Status only', { displayPlacement })
  await finishRouter(host, await host.waitForRouter(), '{"topic":"new","recipientBotIds":[]}')
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toMatchObject({ displayPlacement, turns: [] })
  expect(host.deliveries).toEqual([])
})

it('runs classification outside the business session of the router member', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const post = await host.send('Classify this status')
  const classifier = await host.waitForRouter()
  const sessionId = classifier.send.sessionId
  expect(sessionId).not.toBe(ROUTER)
  expect(host.readOnlySession(sessionId)).toBe('reply-only')
  expect(host.rig.host.deps.toolFreeSession?.(sessionId)).toBe(true)
  expect(host.readOnlySession(ROUTER)).toBeNull()
  expect(() =>
    assertLookAroundMayCall(
      {},
      { method: 'bots.list', orchestrationCompatibilityEvidence: { agentSessionId: sessionId } },
      undefined
    )
  ).toThrow('only replies')
  const business = await host.send('@Router Continue this work', {
    displayPlacement: { kind: 'root' }
  })
  const delivery = await host.waitForDelivery(business.turns[0].operationId)
  expect(delivery.send.sessionId).toBe(ROUTER)
  await finishRouter(host, classifier, '{"topic":"new","recipientBotIds":[]}')
  await host.settle(post.id)
  await eventually(() =>
    expect(host.rig.store.getRecord(sessionId)?.lease.claimStatus).toBe('released')
  )
})

it('closes the isolated classifier when its room is stopped', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const post = await host.send('Classify this status')
  const { send } = await host.waitForRouter()
  await host.groups.stop(ROOM)
  await host.settle(post.id)
  await eventually(() =>
    expect(host.rig.store.getRecord(send.sessionId)?.lease.claimStatus).toBe('released')
  )
  expect(host.groups.store.message(post.id)?.turns).toEqual([])
})

it('closes an allocated classifier session if the native start is refused', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const allocated = Promise.withResolvers<string>()
  host.routerStart.mockImplementationOnce(async (_runtime, _bot, { sessionId }) => {
    if (!sessionId) {
      throw new Error('Router start did not supply its session ID')
    }
    await host.attach(sessionId)
    allocated.resolve(sessionId)
    throw new Error('Native start refused')
  })
  const post = await host.send('@Writer Check the release')
  await host.settle(post.id)
  const sessionId = await allocated.promise
  await eventually(() =>
    expect(host.rig.store.getRecord(sessionId)?.lease.claimStatus).toBe('released')
  )
  expect(host.groups.store.message(post.id)?.turns.map(({ botId }) => botId)).toEqual(['writer'])
  expect(host.routedPrompts).toEqual([])
})

it('rechecks a routed owner question that was stopped during peer lookup', async () => {
  const lookup = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const { host, peerRequests, replyFirst } = await setupPairedRouting(() => {
    lookup.resolve()
    return release.promise
  })
  replyFirst.resolve()
  const post = await host.send('Can someone check the build?')
  await finishRouter(
    host,
    await host.waitForRouter(),
    '{"topic":"new","recipientBotIds":["remote:release-box:release-peer"]}'
  )
  await lookup.promise
  try {
    await host.groups.stop(ROOM, 'remote:release-box:release-peer')
  } finally {
    release.resolve()
  }
  await host.settle(post.id)
  expect(peerRequests).toEqual([])
  expect(host.groups.store.message(post.id)?.remoteAsks).toMatchObject([
    { state: 'failed', stopped: true }
  ])
})

it('delivers explicit mentions when the router turn fails', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const post = await host.send('@Writer @Scout Continue the release')
  const classifier = await host.waitForRouter()
  await finishRouter(host, classifier, '', 'failure')
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId).toSorted()).toEqual([SCOUT, WRITER])
  )
  expect(host.groups.store.message(post.id)?.displayPlacement).toBeUndefined()
  await eventually(() =>
    expect(host.rig.store.getRecord(classifier.send.sessionId)?.lease.claimStatus).toBe('released')
  )
})

it('times out and retains the original topic-only recipient', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const post = await host.send('Who has the status?')
  const { send } = await host.waitForRouter()
  await vi.advanceTimersByTimeAsync(BOT_GROUP_ROUTER_TIMEOUT_MS + 1)
  vi.useRealTimers()
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.groups.store.message(post.id)?.displayPlacement).toBeUndefined()
  await eventually(() =>
    expect(host.rig.store.getRecord(send.sessionId)?.lease.claimStatus).toBe('released')
  )
})

it.each([
  ['malformed JSON', 'a line of prose'],
  ['undecided', '{"topic":"undecided","recipientBotIds":["writer"]}'],
  [
    'a cross-room target',
    '{"topic":"attach","targetMessageId":"foreign","recipientBotIds":["writer"]}'
  ],
  [
    'a missing target',
    '{"topic":"attach","targetMessageId":"missing","recipientBotIds":["writer"]}'
  ],
  [
    'an unknown turn',
    '{"topic":"attach","targetMessageId":"target","targetOperationId":"missing","recipientBotIds":["writer"]}'
  ],
  [
    'an ineligible recipient',
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["foreign-bot"]}'
  ]
])('keeps the post in place without waking an unintended member on %s', async (_reason, answer) => {
  const host = await setup({ autoRouting: ROUTE_CONFIG, replyMode: { kind: 'all' } })
  host.groups.store.put({ ...room, id: 'foreign-room' })
  host.topic('foreign', 'Outside this room', 'foreign-room')
  host.topic('target')
  const post = await host.send('A question without an address')
  await finishRouter(host, await host.waitForRouter(), answer)
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('rejects a display cycle introduced while the router is deciding', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  const target = host.topic('target')
  const post = await host.send('A potential continuation')
  const turn = await host.waitForRouter()
  await host.groups.reparent({
    groupId: ROOM,
    messageId: target.id,
    displayPlacement: { kind: 'attach', messageId: post.id }
  })
  await finishRouter(
    host,
    turn,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["writer"]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('rejects a recipient who left after the router saw the roster', async () => {
  const host = await setup({ autoRouting: ROUTE_CONFIG })
  host.topic('target')
  const post = await host.send('Check the release')
  const turn = await host.waitForRouter()
  const previous = host.groups.store.get(ROOM)
  host.groups.store.put({
    ...previous,
    revision: 2,
    members: previous.members.filter((member) => member.botId !== 'writer')
  })
  await finishRouter(
    host,
    turn,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":["writer"]}'
  )
  await host.settle(post.id)
  expect(host.groups.store.message(post.id)).toEqual(post)
  expect(host.deliveries).toEqual([])
})

it('safely falls back when the configured router is paused', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  host.paused.add('router')
  const post = await host.send('Check progress')
  expect(post.turns.map(({ botId }) => botId)).toEqual(['writer'])
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  expect(host.routedPrompts).toEqual([])
})

it('recovers an interrupted router receipt through the original audience without sending another routing turn', async () => {
  const host = await setup({
    autoRouting: { ...ROUTE_CONFIG, recipientSelection: false },
    replyMode: { kind: 'bot', botId: 'writer' }
  })
  host.topic('target')
  const text = 'Continue my earlier question'
  const post = await host.send(text)
  const old = await host.waitForRouter()
  host.restart()
  await host.settle(post.id)
  await eventually(() =>
    expect(host.deliveries.map(({ sessionId }) => sessionId)).toEqual([WRITER])
  )
  const delivered = await host.send(text, { messageId: post.id })
  expect(delivered.displayPlacement).toBeUndefined()
  expect(host.routedPrompts).toHaveLength(1)
  await finishRouter(
    host,
    old,
    '{"topic":"attach","targetMessageId":"target","recipientBotIds":[]}'
  )
  expect(host.groups.store.message(post.id)).toEqual(delivered)
})

it('resumes the same reserved local operation when the database reopens before native delivery', async () => {
  let onRoomChanged = () => {}
  const host = await setup(
    { autoRouting: ROUTE_CONFIG },
    { notifyBotGroupsChanged: () => onRoomChanged() }
  )
  const text = 'Find the person who can verify this release'
  const post = await host.send(text)
  const turn = await host.waitForRouter()
  const reserved = Promise.withResolvers<string>()
  onRoomChanged = () => {
    const operationId = host.groups.store.message(post.id)?.turns[0]?.operationId
    if (operationId) {
      onRoomChanged = () => {}
      host.restart()
      reserved.resolve(operationId)
    }
  }
  await finishRouter(host, turn, '{"topic":"new","recipientBotIds":["writer"]}')
  const operationId = await reserved.promise
  await eventually(() =>
    expect(
      host.deliveries.map(({ clientMessageId, sessionId }) => ({
        clientMessageId,
        sessionId
      }))
    ).toEqual([{ clientMessageId: operationId, sessionId: WRITER }])
  )
  host.groups.resumePending()
  await host.send(text, { messageId: post.id })
  await eventually(() =>
    expect(host.groups.activeRoutes.size + host.groups.deliveries.size).toBe(0)
  )
  expect(host.deliveries).toHaveLength(1)
  expect(host.routedPrompts).toHaveLength(1)
})

it('reuses the same remote ask after a lost acknowledgement and SQLite reopen', async () => {
  const { host, remoteDb, homeId, peerRequests, firstReceived, replyFirst } =
    await setupPairedRouting()
  const text = 'Who can verify the remote release?'
  const post = await host.send(text)
  expect(post.remoteAsks).toEqual([])
  const turn = await host.waitForRouter()
  expect(peerRequests).toEqual([])
  await finishRouter(
    host,
    turn,
    '{"topic":"new","recipientBotIds":["remote:release-box:release-peer"]}'
  )
  await firstReceived.promise
  const [ask] = host.groups.store.message(post.id)?.remoteAsks ?? []
  expect(remoteDb.getMessageById(ask.requestId)?.to_handle).toBe(`orca_session_id:${homeId}`)
  host.restart()
  await host.settle(post.id)
  replyFirst.resolve()
  expect(peerRequests).toHaveLength(2)
  expect(peerRequests[1]).toEqual(peerRequests[0])
  expect(host.groups.store.message(post.id)).toMatchObject({
    displayPlacement: { kind: 'root' },
    remoteAsks: [{ requestId: ask.requestId, botId: 'release-peer', state: 'sent' }]
  })
  expect(remoteDb.getInbox(10).filter((message) => message.id === ask.requestId)).toHaveLength(1)
  expect(host.deliveries).toEqual([])
  expect(host.routedPrompts).toHaveLength(1)
})
