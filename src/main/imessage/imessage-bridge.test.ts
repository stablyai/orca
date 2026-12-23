import { dirname } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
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

it('acks an unknown-request row once across drains and still posts a later worker report row', async () => {
  const account = 'imessage:gen-skip-1'
  const conversation = { source: 'imessage' as const, externalId: account }
  const rows = [
    {
      account,
      deliveryId: 'aaa-old-request',
      conversation,
      sessionId: 'chat-1',
      epoch: 'ep-1',
      messageId: 'm-1',
      queued: false,
      fill: {
        outcome: 'answered' as const,
        prose: 'stale answer',
        answerDeliveryId: 'aaa-old-request',
        filledAt: start
      }
    },
    {
      account,
      deliveryId: 'report:0001',
      conversation,
      sessionId: 'chat-1',
      epoch: 'ep-1',
      messageId: 'm-2',
      queued: false,
      fill: {
        outcome: 'answered' as const,
        prose: 'worker report',
        answerDeliveryId: 'report:0001',
        filledAt: start
      }
    }
  ]
  const posted: string[] = []
  const sentIds: string[] = []
  const helperCalls = new Map<string, number>()
  const deps: BridgeDeps = {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
    call: async (command) => {
      if (command.kind !== 'reply') {
        return { rows: [] }
      }
      helperCalls.set(command.reply.id, (helperCalls.get(command.reply.id) ?? 0) + 1)
      if (command.reply.request === 'aaa-old-request') {
        return { outcome: 'unknown-request' }
      }
      posted.push(command.reply.id)
      return { outcome: 'submitted' }
    },
    host: () => ({}),
    journal: () => ({
      read: async () => [],
      readOwed: async () => rows.filter((row) => !sentIds.includes(row.deliveryId)),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const key of keys) {
          sentIds.push(key.deliveryId)
        }
      }
    }),
    now: () => start,
    seam: {
      signal: new AbortController().signal,
      watch: () => () => {},
      linkedChat: () => ({ worktreeId: 'workspace', sessionId: 'chat-1' }),
      start: async () => ({ conversation, initial: { outcome: 'accepted' } }),
      send: async () => ({ outcome: 'accepted' }),
      answer: async () => ({ outcome: 'accepted' }),
      cancel: async () => ({ outcome: 'accepted' })
    }
  }
  const bridge = createIMessageBridge(
    {
      generation: 'gen-skip-1',
      botId: 'scout',
      owner: 'self@example.test',
      dedicated: false,
      address: 'self@example.test',
      accountId: 'acc-1',
      deliveryUnknown: false,
      pause: null
    },
    deps
  )
  try {
    await bridge.poll()
    await bridge.poll()
    await bridge.poll()
    expect(posted).toEqual(['answer:report:0001'])
    expect(sentIds).toEqual(['aaa-old-request', 'report:0001'])
    expect(helperCalls.get('answer:aaa-old-request')).toBe(1)
    expect(helperCalls.get('answer:report:0001')).toBe(1)
  } finally {
    bridge.stop()
  }
})

async function openPromptBridge() {
  const { reader, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  let now = start
  const replies: string[] = []
  const call = workerCommands(
    reader.state,
    reader.path,
    async (_target, text) => {
      replies.push(text)
      add(text, 1, now)
      add(text, 0, now + 50)
    },
    () => now
  )
  const { binding } = await call({
    kind: 'open',
    setup: { ...reader.target, botId: 'scout', address: 'self@example.test' }
  })
  const rig = openJournal({ bot: true })
  let linked = false
  const turns: string[] = []
  const answers: string[] = []
  let emit: ConversationWatchListener = () => {}
  const bridge = createIMessageBridge(binding!, {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
    call,
    host: () => ({}),
    journal: () => rig.journal,
    now: () => now,
    seam: {
      signal: new AbortController().signal,
      watch: (_, listener) => {
        emit = listener
        return () => {}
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
        answers.push(String(answer))
        return { outcome: 'accepted' }
      },
      cancel: async () => ({ outcome: 'accepted' })
    }
  })
  onTestFinished(() => {
    bridge.stop()
  })
  const conversation = {
    source: 'imessage' as const,
    externalId: `imessage:${binding!.generation}`
  }
  const send = async (text: string, at = now) => {
    add(text, 0, at)
    await bridge.poll()
  }
  const emitPrompt = (promptId: string) =>
    emit({
      kind: 'prompt',
      conversation,
      paneKey: 'chat',
      worktreeId: 'workspace',
      prompt: {
        kind: 'approval',
        raisedBy: 'conversation',
        promptId,
        tool: 'build',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
  await send('Should I (1) fix it now or (2) defer it?')
  return {
    bridge,
    turns,
    answers,
    replies,
    send,
    emitPrompt,
    advance: (ms: number) => {
      now += ms
    },
    now: () => now
  }
}

it('delivers bare 1/2 replies when no prompt is open', async () => {
  const { turns, send, advance } = await openPromptBridge()
  for (const reply of ['2', '1 more', '2 please', '1 thanks']) {
    advance(1_000)
    await send(reply)
  }
  expect(turns).toEqual([
    'Should I (1) fix it now or (2) defer it?',
    '2',
    '1 more',
    '2 please',
    '1 thanks'
  ])
})

it('filters stray 1/2 replies while a posted prompt is open and answers on the prompt code', async () => {
  const { bridge, turns, answers, replies, send, emitPrompt, advance } = await openPromptBridge()
  emitPrompt('p-open')
  await bridge.poll()
  const code = /Reply 1 (\w+)/.exec(replies[0] ?? '')?.[1]
  expect(code).toBeTruthy()
  advance(1_000)
  await send('2')
  await send('1 more')
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?'])
  expect(answers).toEqual([])
  advance(1_000)
  await send(`2 ${code}`)
  expect(answers).toEqual(['deny'])
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?'])
})

it('delivers a bare 2 sent before a pending prompt has been posted', async () => {
  const { turns, replies, send, emitPrompt, advance, now } = await openPromptBridge()
  emitPrompt('p-unposted')
  advance(1_000)
  await send('2')
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?', '2'])
  expect(replies).toHaveLength(1)
  // A message created before the prompt was posted is also delivered if scanned afterward.
  await send('1', now() - 500)
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?', '2', '1'])
})

it('delivers a bare 2 after a posted prompt is answered', async () => {
  const { bridge, turns, answers, replies, send, emitPrompt, advance } = await openPromptBridge()
  emitPrompt('p-answered')
  await bridge.poll()
  const code = /Reply 1 (\w+)/.exec(replies[0] ?? '')?.[1]
  expect(code).toBeTruthy()
  advance(1_000)
  await send(`2 ${code}`)
  expect(answers).toEqual(['deny'])
  advance(1_000)
  await send(`1 ${code}`)
  await send('2')
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?', '2'])
})

it('delivers a bare 2 after a posted prompt has expired', async () => {
  const { bridge, turns, answers, replies, send, emitPrompt, advance } = await openPromptBridge()
  emitPrompt('p-expired')
  await bridge.poll()
  const code = /Reply 1 (\w+)/.exec(replies[0] ?? '')?.[1]
  expect(code).toBeTruthy()
  advance(300_000)
  await send(`2 ${code}`)
  await send('2')
  expect(answers).toEqual([])
  expect(turns).toEqual(['Should I (1) fix it now or (2) defer it?', '2'])
})
