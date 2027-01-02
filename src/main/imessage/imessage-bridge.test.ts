import { dirname } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  admit,
  installReplyMatrix,
  start as openJournal
} from '../external-conversations/connector-reply-matrix.test-fixture'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import { createIMessageBridge, type BridgeDeps } from './imessage-bridge'
import { disconnect } from './imessage-state'
import { lockLogin, workerCommands } from './imessage-worker'
import { fixture, start } from './self-chat.test-fixture'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))
installReplyMatrix()

it('excludes a second host for the same login and releases ownership on close', () => {
  const { reader } = fixture()
  const dir = dirname(reader.path)
  const lock = lockLogin(dir)
  try {
    expect(() => lockLogin(dir)).toThrow('IMESSAGE_LOCKED')
  } finally {
    lock.close()
  }
  lockLogin(dir).close()
})

it('cancels a paused chat on owner Stop and leaves the pause notice for the next message', async () => {
  const { reader, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const replies: string[] = []
  const call = workerCommands(
    reader.state,
    reader.path,
    async (_, text) => {
      replies.push(text)
    },
    () => start
  )
  const { binding } = await call({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
  if (!binding) {
    throw new Error('binding')
  }
  let running = true
  const unexpected = async (): Promise<never> => {
    throw new Error('paused bot admitted input')
  }
  const bridge = createIMessageBridge(binding, {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: true }),
    host: () => ({}),
    journal: () => null,
    call,
    now: () => start,
    seam: {
      signal: new AbortController().signal,
      watch: () => () => {},
      replyTarget: () => null,
      linkedChat: () => ({ worktreeId: 'workspace', sessionId: 'chat-1' }),
      start: unexpected,
      send: unexpected,
      answer: unexpected,
      cancel: async () => {
        running = false
        return { outcome: 'accepted' }
      }
    }
  })
  add('Stop', 0)
  await bridge.poll()
  expect(running).toBe(false)
  expect(replies).toEqual([])
  add('another request', 0)
  await bridge.poll()
  expect(replies).toEqual([expect.stringMatching(/^\[Scout\] .+/)])
  running = true
  add('Stop', 0)
  await bridge.poll()
  expect(running).toBe(false)
  const { positions } = await call({ kind: 'positions', generation: binding.generation })
  expect(positions?.pending).toBe(0)
  await bridge.disconnect()
})

it('drops a refused message once its sender is told, and keeps it while they are not', async () => {
  const { reader, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const replies: string[] = []
  const runs: string[] = []
  let now = start
  let messagesUp = false
  let reachable = false
  const call = workerCommands(
    reader.state,
    reader.path,
    async (_, text) => {
      if (!messagesUp) {
        return 'not-ready'
      }
      replies.push(text)
      return undefined
    },
    () => now
  )
  const { binding } = await call({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
  if (!binding) {
    throw new Error('binding')
  }
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected')
  }
  const bridge = createIMessageBridge(binding, {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
    host: () => ({}),
    journal: () => null,
    call,
    now: () => now,
    seam: {
      signal: new AbortController().signal,
      watch: () => () => {},
      replyTarget: () => null,
      linkedChat: () => null,
      start: async (_, conversation, id) => {
        runs.push(id)
        return {
          conversation,
          initial: reachable
            ? { outcome: 'accepted' }
            : { outcome: 'refused', reason: 'agent_not_reachable' }
        }
      },
      send: unexpected,
      answer: unexpected,
      cancel: unexpected
    }
  })
  const poll = async () => {
    now += 3000
    await bridge.poll()
  }
  add('question', 0)
  await poll()
  await poll()
  expect(runs).toHaveLength(2)
  messagesUp = true
  await poll()
  expect(replies).toEqual([expect.stringContaining('reach the agent in Orca')])
  reachable = true
  await poll()
  await poll()
  expect(runs).toHaveLength(3)
  add('question', 0, now)
  await poll()
  expect(new Set(runs).size).toBe(2)
  expect(runs).toHaveLength(4)
  expect(replies).toHaveLength(1)
  await bridge.disconnect()
})

it.each([false, true])('recovers Stop on a full page, legacy=%s', async (legacy) => {
  const { reader, writer, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  let now = start
  const call = workerCommands(
    reader.state,
    reader.path,
    async () => {},
    () => now
  )
  const { binding } = await call({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
  if (!binding) {
    throw new Error('binding')
  }
  const { generation } = binding
  const scan = async () => (await call({ kind: 'scan', generation, signature: '[Scout]' })).rows
  const earlier = add('before stop', 0, start, false)
  const count = legacy ? 199 : 200
  for (let i = 0; i < count; i++) {
    add(`waiting ${i}`, 0)
  }
  const adjacent = add('just before stop', 0, start, false)
  if (legacy) {
    add('Stop', 0)
  }
  await scan()
  await scan()
  await scan()
  if (legacy) {
    // The old worker could leave a full page with no priorities. A new answer must not displace Stop.
    reader.state.exec('DELETE FROM pending_control')
    add('1 ABC123', 0)
    expect((await scan())?.map((row) => row.text)).toEqual(['Stop', '1 ABC123'])
  } else {
    add('Stop', 0)
  }
  const later = add('after stop', 0, start, false)
  add('new', 0)
  const rows = await scan()
  expect(rows?.map((row) => row.text)).toEqual(
    legacy ? ['Stop', '1 ABC123', 'new'] : ['Stop', 'new']
  )
  await call({ kind: 'ackThroughStop', generation, key: rows![0].key })
  if (legacy) {
    await call({ kind: 'ack', generation, keys: [rows![1].key] })
  }
  // A late join inside the overlap and one outside it must both respect Stop.
  writer
    .prepare('INSERT INTO chat_message_join VALUES(1,?),(1,?),(1,?)')
    .run(earlier, adjacent, later)
  now += 3_600_000
  expect((await scan())?.map((row) => row.text)).toEqual(['after stop', 'new'])
  now++
  add('old import', 0, start)
  expect(await scan()).toEqual([])
  expect((await call({ kind: 'positions', generation })).positions?.pending).toBe(0)
})

it('a late join for Stop precedes a full page of newer pre-upgrade requests', async () => {
  const { reader, writer, add, restart } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const commands = () =>
    workerCommands(
      reader.state,
      reader.path,
      async () => {},
      () => start
    )
  let call = commands()
  const { binding } = await call({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
  const scan = async () =>
    (await call({ kind: 'scan', generation: binding!.generation, signature: '[Scout]' })).rows
  const stop = add('Stop', 0, start, false)
  for (let i = 0; i < 200; i++) {
    add(`new ${i}`, 0)
  }
  await scan()
  await scan()
  await scan()
  reader.state.exec('DROP TABLE pending_control')
  restart()
  call = commands()
  await call({ kind: 'open' })
  writer.prepare('INSERT INTO chat_message_join VALUES(1,?)').run(stop)
  const rows = await scan()
  expect(rows?.[0].text).toBe('Stop')
  expect(rows?.[1].text).toBe('new 0')
  expect(rows).toHaveLength(200)
})

it.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false],
  [false, 'replacement turn']
] as const)(
  'keeps requests in order without delaying approvals and lets Stop discard both, dedicated=%s stop=%s',
  async (dedicated, stop) => {
    const { reader, writer, restart, add } = fixture()
    disconnect(reader.state, reader.connection, reader.target)
    const owner = dedicated ? 'owner@example.test' : 'self@example.test'
    if (dedicated) {
      writer.exec(
        "UPDATE chat SET chat_identifier='owner@example.test',guid='dedicated'; UPDATE handle SET id='owner@example.test' WHERE ROWID=1"
      )
    }
    const setup = {
      ...reader.target,
      botId: 'scout',
      address: owner,
      ...(dedicated ? { chatGuid: 'dedicated', dedicatedAccount: 'self@example.test' } : {})
    }
    let now = start
    const replies: string[] = []
    const commands = () =>
      workerCommands(
        reader.state,
        reader.path,
        async (target, text) => {
          expect(target.address).toBe(owner)
          replies.push(text)
          add(text, 1, now)
        },
        () => now
      )
    let call = commands()
    const { binding } = await call({ kind: 'open', setup })
    if (!binding) {
      throw new Error('binding')
    }
    let rig = openJournal({ bot: true })
    let linked = false
    const turns: string[] = []
    const answers: string[] = []
    let turnId = 101
    const cancelledTurns: (number | null | undefined)[] = []
    let messagesReady = false
    let answerReady = false
    let emit: ConversationWatchListener = () => {}
    const deps: BridgeDeps = {
      bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
      call: (command) => call(command),
      host: () => ({}),
      journal: () => rig.journal,
      now: () => now,
      seam: {
        signal: new AbortController().signal,
        replyTarget: () => ({
          key: { source: 'imessage', externalId: `imessage:${binding.generation}` },
          turnId,
          worktreeId: 'workspace',
          place: 'chat'
        }),
        watch: (_, listener) => {
          emit = listener
          return () => {
            emit = () => {}
          }
        },
        linkedChat: () => (linked ? { worktreeId: 'workspace', sessionId: 'chat-1' } : null),
        start: async (_, conversation, deliveryId, input) => {
          linked = true
          turns.push(input.prompt)
          admit(rig.db, 'm1', {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: input.prompt }],
            connectorDelivery: { conversation, deliveryId, account: input.reply!.account }
          })
          return { conversation, initial: { outcome: 'accepted' } }
        },
        send: async (_host, _key, _id, msg) => {
          if (msg.text === 'first' && !messagesReady) {
            return { outcome: 'refused', reason: 'delivery_backlog_full' }
          }
          turns.push(msg.text)
          return { outcome: 'accepted' }
        },
        answer: async (_host, _key, _prompt, answer) => {
          if (answer === 'deny' && !answerReady) {
            return { outcome: 'refused', reason: 'agent_not_reachable' }
          }
          answers.push(String(answer))
          return { outcome: 'accepted' }
        },
        cancel: async (_host, _key, _id, target) => {
          if (!answerReady) {
            return { outcome: 'refused', reason: 'agent_not_reachable' }
          }
          cancelledTurns.push(target)
          return { outcome: 'accepted' }
        }
      }
    }
    let bridge = createIMessageBridge(binding, deps)
    const outsider = add('outsider', 0, now)
    writer.prepare('UPDATE message SET handle_id=2 WHERE ROWID=?').run(outsider)
    if (dedicated) {
      add('private outgoing', 1, now)
    } else {
      add('question', 1, now)
    }
    add('question', 0, now)
    // Crash after checkpointing the Messages rows but before admitting the request.
    await call({
      kind: 'scan',
      generation: binding.generation,
      signature: dedicated ? '' : '[Scout]'
    })
    restart()
    call = commands()
    await call({ kind: 'open' })
    await bridge.poll()
    expect(turns).toEqual(['question'])
    bridge.stop()
    rig.db.close()
    restart()
    call = commands()
    expect((await call({ kind: 'open' })).binding).toEqual(binding)
    bridge = createIMessageBridge(binding, deps)
    rig = openJournal({ bot: true })
    const conversation = {
      source: 'imessage' as const,
      externalId: `imessage:${binding.generation}`
    }
    const prompt = {
      kind: 'approval' as const,
      promptId: 'p',
      tool: 'build',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ]
    }
    const event = {
      kind: 'prompt' as const,
      conversation,
      paneKey: 'chat',
      worktreeId: 'workspace'
    }
    emit({ ...event, prompt: { ...prompt, raisedBy: 'orca' } })
    await bridge.poll()
    expect(replies).toEqual([])
    emit({ ...event, prompt: { ...prompt, raisedBy: 'conversation' } })
    await bridge.poll()
    const code = /Reply 1 (\w+)/.exec(replies[0])?.[1]
    expect(code).toBeTruthy()
    now += 3000
    add('1', 0, now)
    add('1 INVALID', 0, now)
    add(`> 1 ${code}`, 0, now)
    add('first', 0, now)
    add('second', 0, now)
    add(`2 ${code}`, 0, now)
    add(`1 ${code}`, 0, now)
    if (stop) {
      add('do not run', 0, now)
      add('Stop', 0, now)
      add('after stop', 0, now)
      if (stop === true && !dedicated) {
        // The old worker checkpointed these rows before it could mark Stops and answers.
        await call({ kind: 'scan', generation: binding.generation, signature: '[Scout]' })
        reader.state.exec('DELETE FROM pending_control')
      }
    }
    await bridge.poll()
    expect(answers).toEqual([])
    expect(cancelledTurns).toEqual([])
    expect(turns).toEqual(['question'])
    answerReady = true
    messagesReady = Boolean(stop)
    if (stop === 'replacement turn') {
      bridge.stop()
      restart()
      call = commands()
      await call({ kind: 'open' })
      turnId = 202
      bridge = createIMessageBridge(binding, deps)
    }
    await bridge.poll()
    expect(cancelledTurns).toEqual(stop === true ? [101] : [])
    expect(answers).toEqual(stop ? [] : ['deny'])
    expect(turns).toEqual(stop ? ['question', 'after stop'] : ['question'])
    messagesReady = true
    await bridge.poll()
    const expected = stop ? ['question', 'after stop'] : ['question', 'first', 'second']
    expect(turns).toEqual(expected)
    rig.show([rig.message('m1'), ...rig.turn('item:t1', 'm1', 'completed', 'Done')])
    await rig.recovery.boot()
    await bridge.poll()
    expect(replies.slice(1)).toEqual([dedicated ? 'Done' : '[Scout] Done'])
    now += 61500
    add(replies[1], dedicated ? 1 : 0, now - 61500 + 50)
    const duplicate = add(replies[1], 1, now)
    writer
      .prepare('UPDATE message SET guid=(SELECT guid FROM message WHERE ROWID=?) WHERE ROWID=?')
      .run(duplicate - 2, duplicate)
    await bridge.poll()
    expect(turns).toEqual(expected)
    expect(replies).toHaveLength(2)
    add('progress\n2\n1 build\nremaining', 0, now)
    await bridge.poll()
    expect(turns).toEqual([...expected, 'progress\n2\n1 build\nremaining'])
    await bridge.disconnect()
    add('after disconnect', 0, now)
    await bridge.poll()
    expect(turns).toHaveLength(expected.length + 1)
    expect(await commands()({ kind: 'open' })).toEqual({})
  }
)
