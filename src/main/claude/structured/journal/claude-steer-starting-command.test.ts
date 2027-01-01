import { afterEach, expect, it } from 'vitest'
import { readTestJournalSnapshot } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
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
import { openClaudeSessionHarness } from './claude-steer-handoff.test-support'

// Claude drops a command it has only just begun when a message reaches it in that moment, and can
// move it to the background only once it has reported it. The real queue and the real adapter run
// here; only the CLI is scripted.

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

type Chat = Awaited<ReturnType<typeof working>>

/** A Claude chat in its first turn. */
async function working() {
  const claude = openClaudeSessionHarness({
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
  /** The texts Claude got after the first message. */
  const got = () =>
    claude.sent
      .slice(1)
      .map(({ message }) => JSON.stringify(message).match(/mail|first|second/)?.[0])
  const begin = (id: string) =>
    emit({
      type: 'assistant',
      message: {
        id: `msg-${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'cat log' } }]
      }
    })
  return {
    claude,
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
    end: (id: string) =>
      emit({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '' }] }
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
    answer: (
      prompt: { itemId: string; expectedRevision: number },
      answer: 'allow' | 'deny' | 'dismiss'
    ) => {
      if (answer === 'dismiss') {
        const envelope = current.envelope({ prompt }, 'agentSession.cancel', hostTestOperationId())
        return current.host.mutations.cancel(QUEUED_RIG_CALLER, { envelope, prompt })
      }
      const fields = { ...prompt, optionId: answer }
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

it('keeps messages queued in order until every begun command is reported, and lets mail pass', async () => {
  const chat = await working()
  chat.begin('one')
  chat.begin('two')
  await chat.rig.send('first').result
  await chat.rig.send('second').result
  await chat.rig.send('mail', undefined, { from: MAIL }).result
  await eventually(() => expect(chat.got()).toEqual(['mail']))
  chat.report('one')
  await chat.stillWaiting(2)

  chat.report('two')
  // Claude has still not read the mail.
  await eventually(() => expect(chat.got()).toEqual(['mail', 'first']))
  expect(chat.claude.moved).toEqual(['one', 'two'])
  chat.echo(1)
  chat.echo(2)
  await eventually(() => expect(chat.got()).toEqual(['mail', 'first', 'second']))
})

it.each([
  ['the command ends', (chat: Chat) => chat.end('one')],
  [
    'Claude goes idle without a result',
    (chat: Chat) => chat.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  ]
])('lets a waiting message go when %s', async (_, over) => {
  const chat = await working()
  chat.begin('one')
  await chat.rig.send('first').result
  await chat.stillWaiting(1)

  over(chat)
  await eventually(() => expect(chat.got()).toEqual(['first']))
  expect(chat.claude.moved).toEqual([])
})

it('waits for the command an approval has only just started', async () => {
  const chat = await working()
  const prompt = await chat.askFirst('one')
  await chat.rig.send('first').result
  // The command was called longer ago than the limit, but starts only with the answer.
  chat.end('one')
  await chat.stillWaiting(1)

  expect(await chat.answer(prompt, 'allow')).toMatchObject({ ok: true })
  await chat.stillWaiting(1)
  chat.report('one')
  await eventually(() => expect(chat.got()).toEqual(['first']))
})

it.each(['deny', 'dismiss'] as const)(
  'lets a waiting message go at once on %s, before Claude says the command is over',
  async (answer) => {
    const chat = await working()
    const prompt = await chat.askFirst('one')
    await chat.rig.send('first').result
    await chat.stillWaiting(1)

    expect(await chat.answer(prompt, answer)).toMatchObject({ ok: true })
    await chat.stillWaiting(0)
    await eventually(() => expect(chat.got()).toEqual(['first']))
  }
)

it('never writes a message stopped while it waits, and keeps it as a card', async () => {
  const chat = await working()
  chat.begin('one')
  await chat.rig.send('first').result
  await chat.stillWaiting(1)
  await chat.rig.stop()
  chat.end('one')
  chat.emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  await chat.stillWaiting(1)
  expect(chat.got()).toEqual([])
  expect(await chat.rig.queuePause()).toMatchObject({ reason: 'stopped' })
})
