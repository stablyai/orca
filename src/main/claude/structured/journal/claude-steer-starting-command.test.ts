import { afterEach, expect, it } from 'vitest'
import { readTestJournalSnapshot } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  commitInputDecision,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { ClaudeControlRequestError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { openClaudeSessionHarness } from './claude-steer-handoff.test-support'

// A message sent as `now` makes Claude drop a command it has called but not begun, and the command
// can be moved to the background only once Claude reports it. The real queue and the real adapter
// run here; only the CLI is scripted.

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A Claude chat in its first turn. */
async function working(options?: { interrupt?: () => Promise<undefined>; refusesMove?: boolean }) {
  const claude = openClaudeSessionHarness({
    ...options,
    onSettled: (settlement) => void rig?.host.mutations.settleLateDispatch(settlement)
  })
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: { adapter: claude.adapter }
  })
  rig = current
  let at = 12_000
  const emit = (message: Record<string, unknown>) =>
    claude.emit((at += 10), { uuid: `frame-${at}`, ...message })
  const echo = (index: number) => emit({ ...claude.sent[index], isReplay: true })
  await current.send('work').result
  await eventually(() => expect(claude.sent).toHaveLength(1))
  emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  emit({
    type: 'system',
    subtype: 'init',
    model: 'claude-haiku-4-5-20251001',
    permissionMode: 'default',
    claude_code_version: '2.1.339'
  })
  echo(0)
  await eventually(() => expect(current.host.readStatusSummary(SESSION)?.status).toBe('working'))
  /** What Claude got after the first message, and how it joins the running step. */
  const got = () =>
    claude.sent
      .slice(1)
      .map(({ message, priority }) => [
        JSON.stringify(message).match(/first|second/)?.[0],
        priority
      ])
  const begin = (id: string, name = 'Bash') =>
    emit({
      type: 'assistant',
      message: {
        id: `msg-${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name, input: { command: 'cat log' } }]
      }
    })
  const stream = (event: Record<string, unknown>) => emit({ type: 'stream_event', event })
  return {
    claude,
    /** Claude starts its next request and writes a block of this type. */
    write: (type: 'text' | 'thinking' | 'tool_use') => {
      stream({ type: 'message_start', message: { id: 'msg-w', role: 'assistant', content: [] } })
      stream({ type: 'content_block_start', index: 0, content_block: { type, [type]: '' } })
    },
    emit,
    echo,
    got,
    rig: current,
    begin,
    report: (id: string) =>
      emit({
        type: 'system',
        subtype: 'task_started',
        task_id: `task-${id}`,
        tool_use_id: id,
        task_type: 'local_bash'
      }),
    /** Claude calls a command and asks before it runs it. */
    askFirst: async (id: string) => {
      begin(id)
      void claude.askToRun(id)
      const open = async () =>
        (await readTestJournalSnapshot(current.journal())).items.find(
          ({ body }) => body.kind === 'approval' && body.resolution.state === 'pending'
        )
      await eventually(async () => expect(await open()).toBeDefined())
      const { itemId, revision } = (await open())!
      return { itemId, expectedRevision: revision }
    },
    allow: (prompt: { itemId: string; expectedRevision: number }) => {
      const fields = { ...prompt, optionId: 'allow' }
      const method = 'agentSession.respondTo:approval'
      return current.host.mutations.respondToPrompt(QUEUED_RIG_CALLER, {
        ...fields,
        kind: 'approval',
        envelope: current.envelope(fields, method, hostTestOperationId())
      })
    },
    /** The queue has looked again and left `count` messages waiting. */
    stillWaiting: async (count: number) => {
      for (let look = 0; look < 5; look += 1) {
        await current.host.serialize(SESSION, async () => {})
      }
      expect(await current.drafts()).toHaveLength(count)
    }
  }
}

it('hands a message over at once and moves the command whenever Claude reports it', async () => {
  const chat = await working()
  chat.begin('one')
  await chat.rig.send('first').result
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))
  expect(chat.claude.moved).toEqual([])

  chat.report('one')
  expect(chat.claude.moved).toEqual(['one'])
  chat.echo(1)
  await chat.rig.send('second').result
  await eventually(() =>
    expect(chat.got()).toEqual([
      ['first', 'next'],
      ['second', 'now']
    ])
  )
})

it('moves both commands of one batch, each once Claude reports it', async () => {
  const chat = await working()
  chat.begin('one')
  chat.begin('two')
  await chat.rig.send('first').result
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))

  chat.report('one')
  expect(chat.claude.moved).toEqual(['one'])
  // Claude begins the second only now.
  chat.report('two')
  expect(chat.claude.moved).toEqual(['one', 'two'])
})

it('keeps a command an approval has only just started', async () => {
  const chat = await working()
  const prompt = await chat.askFirst('one')
  await chat.rig.send('first').result
  await chat.stillWaiting(1)

  expect(await chat.allow(prompt)).toMatchObject({ ok: true })
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))
  chat.report('one')
  expect(chat.claude.moved).toEqual(['one'])
})

/** Sends past the queue, with `admission` as the host's last check before the write. */
function dispatchWith(
  chat: Awaited<ReturnType<typeof working>>,
  admission: StructuredAgentSessionAdmitFreshInput,
  sentNow?: true
) {
  return chat.claude.adapter.dispatch({
    sessionId: SESSION,
    clientMessageId: 'steer',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'first' }] },
    fence: 1,
    admitFreshInput: admission,
    sentNow
  })
}

it('moves a command called, or called and reported, while the message is let in', async () => {
  const chat = await working()
  await dispatchWith(chat, async (enqueue) => {
    chat.begin('one')
    chat.report('one')
    chat.begin('two')
    return letIn(enqueue)
  })
  expect(chat.got()).toEqual([['first', 'next']])
  expect(chat.claude.moved).toEqual(['one'])
  chat.report('two')
  expect(chat.claude.moved).toEqual(['one', 'two'])
})

const letIn: StructuredAgentSessionAdmitFreshInput = async (enqueue) =>
  commitInputDecision(enqueue('own', true))

it('lets text end whole and moves a command that follows it', async () => {
  const chat = await working()
  chat.write('text')
  await dispatchWith(chat, letIn)
  expect(chat.got()).toEqual([['first', 'next']])
  chat.begin('one')
  chat.report('one')
  expect(chat.claude.moved).toEqual(['one'])
})

it('keeps the result of a tool Claude cannot move', async () => {
  const chat = await working()
  chat.write('thinking')
  chat.begin('edit', 'Edit')
  await dispatchWith(chat, letIn, true)
  expect(chat.got()).toEqual([['first', 'next']])
})

it('cuts in on thinking, and on text only for a person who pressed Send now', async () => {
  const thinking = await working()
  thinking.write('thinking')
  await dispatchWith(thinking, letIn)
  expect(thinking.got()).toEqual([['first', 'now']])
  await rig?.dispose()

  const text = await working()
  text.write('text')
  const queued = await text.rig.send('first', 'queue-if-active').result
  const card = queued.ok && 'queued' in queued.value ? queued.value.queued.messageId : ''
  await text.stillWaiting(1)
  expect(await text.rig.sendNow(card)).toMatchObject({ ok: true })
  await eventually(() => expect(text.got()).toEqual([['first', 'now']]))
})

it('never cuts into a tool call Claude is still writing, even for Send now', async () => {
  const chat = await working()
  chat.write('tool_use')
  await dispatchWith(chat, letIn, true)
  expect(chat.got()).toEqual([['first', 'next']])
})

it('never cuts into a command Claude would not move, even for Send now', async () => {
  const chat = await working({ refusesMove: true })
  chat.begin('one')
  chat.report('one')
  await dispatchWith(chat, letIn, true)
  expect(chat.claude.moved).toEqual(['one'])
  expect(chat.got()).toEqual([['first', 'next']])
})

it('moves no command of the turn the message opens', async () => {
  const chat = await working()
  chat.begin('one')
  await chat.rig.send('first').result
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))
  // The command ends unreported and with it the turn; Claude echoes the message late.
  chat.emit({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'one', content: '' }] }
  })
  chat.emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  chat.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  chat.emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  chat.begin('unrelated')
  chat.report('unrelated')
  chat.echo(1)
  expect(chat.claude.moved).toEqual([])
})

it('moves nothing for a message that was never written', async () => {
  const chat = await working()
  chat.begin('one')
  await expect(dispatchWith(chat, async () => ({ kind: 'acquire' }))).rejects.toThrow()
  chat.claude.failNextWrite(() => chat.report('one'))
  await expect(dispatchWith(chat, letIn)).resolves.toMatchObject({
    state: 'rejected'
  })
  expect(chat.got()).toEqual([])
  expect(chat.claude.moved).toEqual([])
})

it('moves nothing after a Stop, unless Claude refuses the Stop', async () => {
  const answers: (() => void)[] = []
  const refused = new ClaudeControlRequestError('interrupt', 'no')
  let refuse = true
  const chat = await working({
    interrupt: () =>
      new Promise((resolve, reject) => {
        answers.push(() => (refuse ? reject(refused) : resolve(undefined)))
      })
  })
  const stop = () => chat.claude.adapter.cancelTurn({ sessionId: SESSION, fence: 1 })
  chat.begin('one')
  chat.begin('two')
  await chat.rig.send('first').result
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))

  const first = stop()
  await eventually(() => expect(answers).toHaveLength(1))
  chat.report('one')
  expect(chat.claude.moved).toEqual([])
  answers[0]()
  expect(await first).toMatchObject({ cancelled: false })
  expect(chat.claude.moved).toEqual(['one'])

  refuse = false
  const second = stop()
  await eventually(() => expect(answers).toHaveLength(2))
  answers[1]()
  expect(await second).toEqual({ cancelled: true })
  chat.report('two')
  expect(chat.claude.moved).toEqual(['one'])
})

it.each([
  { reads: 'mail during its command', ownCycle: false, turns: [['wake', 'success']] },
  {
    reads: 'a message in a cycle of its own',
    ownCycle: true,
    turns: [
      ['wake', 'superseded'],
      ['message', 'success']
    ]
  }
])("ends a finished task's turn once when Claude reads $reads", async ({ ownCycle, turns }) => {
  const claude = openClaudeSessionHarness()
  await claude.startSession()
  let at = 0
  const emit = (message: Record<string, unknown>) =>
    claude.emit((at += 10), { uuid: `frame-${at}`, ...message })
  const sendMail = () =>
    claude.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'mail',
      fence: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'The answer is blue' }],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: { message: 'mail-notice', mailbox: 'm', dispatchId: null, messages: [] }
        }
      }
    })
  const task = { task_id: 'task-1', tool_use_id: 'launch-1', status: 'completed' }
  emit({ type: 'system', subtype: 'task_notification', ...task, uuid: 'wake' })
  if (ownCycle) {
    await sendMail()
    emit({ type: 'command_lifecycle', command_uuid: claude.sent[0]!.uuid, state: 'started' })
  }
  emit({ type: 'system', subtype: 'init' })
  const content = [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'check' } }]
  emit({ type: 'assistant', message: { id: 'msg-1', role: 'assistant', content } })
  if (!ownCycle) {
    await sendMail()
    const result = { type: 'tool_result', tool_use_id: 'tool-1', content: 'done' }
    emit({ type: 'user', message: { role: 'user', content: [result] } })
  }
  emit({ ...claude.sent[0], isReplay: true })
  emit({ type: 'result', subtype: 'success', is_error: false })

  const ended = [...claude.itemsById.values()].flatMap(({ body }) => {
    const turn = readAgentJournalTurn(body)
    return turn ? [[turn.turnId === 'wake' ? 'wake' : 'message', turn.outcome]] : []
  })
  expect(ended).toEqual(turns)
})
