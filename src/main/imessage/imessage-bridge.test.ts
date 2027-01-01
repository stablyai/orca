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

it.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false]
])(
  'keeps refused approvals ordered unless Stop discards the backlog, dedicated=%s stop=%s',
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
    let cancelled = false
    let reachable = false
    let emit: ConversationWatchListener = () => {}
    const deps: BridgeDeps = {
      bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
      call: (command) => call(command),
      host: () => ({}),
      journal: () => rig.journal,
      now: () => now,
      seam: {
        signal: new AbortController().signal,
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
          turns.push(msg.text)
          return { outcome: 'accepted' }
        },
        answer: async (_host, _key, _prompt, answer) => {
          if (!reachable) {
            return { outcome: 'refused', reason: 'agent_not_reachable' }
          }
          answers.push(String(answer))
          return { outcome: 'accepted' }
        },
        cancel: async () => {
          cancelled = true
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
    add(`2 ${code}`, 0, now)
    add(`1 ${code}`, 0, now)
    if (stop) {
      add('do not run', 0, now)
      add('Stop', 0, now)
    }
    await bridge.poll()
    expect(answers).toEqual([])
    expect(cancelled).toBe(stop)
    reachable = true
    await bridge.poll()
    expect(turns).toEqual(['question'])
    expect(answers).toEqual(stop ? [] : ['deny'])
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
    expect(turns).toEqual(['question'])
    expect(replies).toHaveLength(2)
    add('progress\n2\n1 build\nremaining', 0, now)
    await bridge.poll()
    expect(turns).toEqual(['question', 'progress\n2\n1 build\nremaining'])
    await bridge.disconnect()
    add('after disconnect', 0, now)
    await bridge.poll()
    expect(turns).toHaveLength(2)
    expect(await commands()({ kind: 'open' })).toEqual({})
  }
)

it('accepts an async question answer with its original reply code after a restart', async () => {
  const { reader, add, writer } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const replies: string[] = []
  const answers: string[] = []
  const turns: string[] = []
  let now = start
  let linked = false
  const rig = openJournal({ bot: true })
  let emit: ConversationWatchListener = () => {}
  const commands = () =>
    workerCommands(
      reader.state,
      reader.path,
      async (_target, text) => {
        replies.push(text)
        add(text, 1, now)
      },
      () => now
    )
  let call = commands()
  const { binding } = await call({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
  if (!binding) {
    throw new Error('binding')
  }
  const conversation = {
    source: 'imessage' as const,
    externalId: `imessage:${binding.generation}`
  }
  const asyncPrompt = {
    kind: 'question' as const,
    promptId: 'async-q-1',
    question: 'Deploy now?',
    raisedBy: 'conversation' as const,
    outlivesTurn: true as const,
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' }
    ]
  }
  const deps: BridgeDeps = {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
    host: () => ({}),
    journal: () => rig.journal,
    call: (command) => call(command),
    now: () => now,
    seam: {
      signal: new AbortController().signal,
      watch: (_host, listener) => {
        emit = listener
        return () => {
          emit = () => {}
        }
      },
      linkedChat: () => (linked ? { worktreeId: 'workspace', sessionId: 'chat-1' } : null),
      start: async (_host, conv, deliveryId, input) => {
        linked = true
        turns.push(input.prompt)
        admit(rig.db, 'm1', {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: input.prompt }],
          connectorDelivery: { conversation: conv, deliveryId, account: input.reply!.account }
        })
        return { conversation: conv, initial: { outcome: 'accepted' } }
      },
      send: async (_host, _key, _id, msg) => {
        turns.push(msg.text)
        return { outcome: 'accepted' }
      },
      answer: async (_host, _key, _prompt, answer) => {
        answers.push(String(answer))
        return { outcome: 'accepted' }
      },
      cancel: async () => ({ outcome: 'accepted' })
    }
  }
  let bridge = createIMessageBridge(binding, deps)
  add('deploy?', 0, now)
  await bridge.poll()
  emit({
    kind: 'prompt',
    conversation,
    paneKey: 'chat',
    worktreeId: 'workspace',
    prompt: asyncPrompt
  })
  await bridge.poll()
  const code = /Reply 1 ([A-F0-9]{6})/.exec(replies[0] ?? '')?.[1]
  expect(code).toBeTruthy()

  // Restart the worker and bridge while the async question is still unanswered.
  bridge.stop()
  call = commands()
  expect((await call({ kind: 'open' })).binding).toEqual(binding)
  bridge = createIMessageBridge(binding, deps)
  emit({
    kind: 'prompt',
    conversation,
    paneKey: 'chat',
    worktreeId: 'workspace',
    prompt: asyncPrompt
  })
  await bridge.poll()
  // Already sent before restart, so it must not be sent again.
  expect(replies).toHaveLength(1)

  // Answer well past the 5-minute approval window using the original code.
  now += 10 * 60_000
  const answerRow = add(`2 ${code}`, 0, now)
  writer.prepare('UPDATE message SET handle_id=1 WHERE ROWID=?').run(answerRow)
  await bridge.poll()
  expect(answers).toEqual(['no'])
  expect(turns).toEqual(['deploy?'])
  bridge.stop()
  rig.db.close()
})
