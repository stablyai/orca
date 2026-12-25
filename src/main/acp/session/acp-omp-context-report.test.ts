import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(async () => {
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

const Prompt = z.object({ prompt: z.array(z.object({ text: z.string() })) })

// Captured from OMP 19.6.1.
const REPORT = [
  'Context window: 524288 tokens (2% used)',
  '  System prompt    [░░░░░░░░░░░░░░░░░░░░░░░░] 1%  2930 tokens',
  '  Instruction files [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  353 tokens',
  '  Messages         [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  983 tokens',
  '  Auto-compact buf [████░░░░░░░░░░░░░░░░░░░░] 15%  78643 tokens',
  '  Free             [████████████████████░░░░] 83%  441379 tokens',
  'Snapcompact: inactive (model has no image input)'
].join('\n')

async function openOmpRun(commands: string[]) {
  const run = await acquireScriptedAcpRun({ toolFree: false, spec: acpLaunchSpecFor('omp')! })
  const { agent, session, steps } = run
  const update = (fields: Record<string, unknown>) =>
    agent.notify('session/update', { sessionId: 'agent-1', update: fields })
  update({
    sessionUpdate: 'available_commands_update',
    availableCommands: commands.map((name) => ({ name, description: name }))
  })
  await tick()
  return {
    steps,
    prompts: () => agent.frames.filter(({ method }) => method === 'session/prompt'),
    say: (text: string, messageId: string) =>
      update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }),
    sent: () =>
      agent.frames
        .filter(({ method }) => method === 'session/prompt' || method === 'session/cancel')
        .map(({ method, params }) =>
          method === 'session/cancel' ? method : Prompt.parse(params).prompt[0]?.text
        ),
    answer: async (index: number, stopReason = 'end_turn') => {
      const prompts = agent.frames.filter(({ method }) => method === 'session/prompt')
      agent.reply(prompts[index]!, { stopReason })
      await tick()
    },
    send: async (id: string) => {
      session.turns!.dispatch(
        { clientMessageId: id, prompt: [{ type: 'text', text: id }], requestedAt: 1 },
        'steer'
      )
      await tick()
    }
  }
}

it('records the breakdown without showing it, and a message sent meanwhile keeps its own reply', async () => {
  const chat = await openOmpRun(['context'])
  await chat.send('first')
  chat.say('one', 'm1')
  await chat.answer(0)
  expect(chat.prompts()[1]?.params).toMatchObject({ prompt: [{ type: 'text', text: '/context' }] })

  await chat.send('second')
  expect(chat.sent()).toEqual(['first', '/context', 'second'])
  chat.say(REPORT, 'm2')
  await chat.answer(1)
  chat.say('two', 'm3')
  await chat.answer(2)

  const written = JSON.stringify(chat.steps)
  expect(written).toContain('"two"')
  expect(written).not.toContain('Context window:')
  expect(written).toContain(
    JSON.stringify({
      usedTokens: 4266,
      windowTokens: 524288,
      percentage: 2,
      categories: [
        { name: 'System prompt', tokens: 2930 },
        { name: 'Instruction files', tokens: 353 },
        { name: 'Messages', tokens: 983 },
        { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 78643 },
        { id: 'free_space', name: 'Free space', tokens: 441379 }
      ]
    }).slice(1, -1)
  )
})

it('shows output that was not the reply, and hides a reply it cannot read', async () => {
  const chat = await openOmpRun(['context'])
  await chat.send('first')
  await chat.answer(0)
  chat.say('background job finished', 'm1')
  chat.say('a report in a new format', 'm2')
  await chat.answer(1)

  const written = JSON.stringify(chat.steps)
  expect(written).toContain('background job finished')
  expect(written).not.toContain('a report in a new format')
})

it('never sends the command to an agent that does not list it', async () => {
  const chat = await openOmpRun(['compact'])
  await chat.send('first')
  await chat.answer(0)
  expect(chat.prompts()).toHaveLength(1)
})

it('shows a reply whole when the command is never answered', async () => {
  const chat = await openOmpRun(['context'])
  await chat.send('first')
  await chat.answer(0)
  await chat.send('second')
  chat.say('two', 'm1')
  await chat.answer(2)

  expect(JSON.stringify(chat.steps)).toContain('"two"')
})

it('cancels a stuck command once, before the next message, and hides its late reply', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const chat = await openOmpRun(['context'])
  await chat.send('first')
  await chat.answer(0)
  vi.setSystemTime(Date.now() + 2_000)
  await chat.send('second')
  expect(chat.sent()).toEqual(['first', '/context', 'session/cancel', 'second'])

  chat.say(REPORT, 'm1')
  await chat.answer(1, 'cancelled')
  chat.say('two', 'm2')
  await chat.answer(2)

  expect(chat.sent()).toEqual(['first', '/context', 'session/cancel', 'second', '/context'])
  const written = JSON.stringify(chat.steps)
  expect(written).toContain('"two"')
  expect(written).not.toContain('Context window:')
})

it('shows the reply when the person types the command', async () => {
  const chat = await openOmpRun(['context'])
  await chat.send('/context')
  chat.say(REPORT, 'm1')
  await chat.answer(0)

  expect(JSON.stringify(chat.steps)).toContain('Context window:')
})

it('hides a report a kept agent replays into a turn that did not ask for it', async () => {
  const chat = await openOmpRun(['context'])
  await chat.send('first')
  chat.say(REPORT, 'm1')
  chat.say('one', 'm2')
  await chat.answer(0)

  const written = JSON.stringify(chat.steps)
  expect(written).toContain('"one"')
  expect(written).not.toContain('Context window:')
})
