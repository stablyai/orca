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
  /** What Claude got after the first message, and how it joins the running step. */
  const got = () =>
    claude.sent
      .slice(1)
      .map(({ message, priority }) => [
        JSON.stringify(message).match(/first|second/)?.[0],
        priority
      ])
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

it('does not move a command of the turn after a Stop', async () => {
  const chat = await working()
  chat.begin('one')
  await chat.rig.send('first').result
  await eventually(() => expect(chat.got()).toEqual([['first', 'next']]))
  await chat.rig.stop()
  chat.emit({ type: 'result', subtype: 'success', is_error: false, result: '' })

  chat.begin('two')
  chat.report('two')
  expect(chat.claude.moved).toEqual([])
})
