import { afterEach, expect, it } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { readAcpLiveOptions } from '../options/acp-live-options'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { acpSteerCommand } from '../turns/acp-pending-steers'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import { interruptAcpTurn } from '../turns/acp-structured-stop'
import { isAcpReadySession } from './children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(removeScriptedAcpRunFolders)

const message = (text: string) => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text }]
})

async function runningHermes(advertise = true) {
  const { session, agent, settled } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: HERMES_LAUNCH_SPEC
  })
  if (!isAcpReadySession(session)) {
    throw new Error('Session did not open')
  }
  const send = (id: string, text: string) =>
    session.turns.dispatch(
      {
        clientMessageId: id,
        prompt: message(text).blocks,
        requestedAt: 1,
        steerCommand: acpSteerCommand(session, message(text))
      },
      'steer'
    )
  send('primary', 'Keep working')
  if (advertise) {
    agent.notify('session/update', {
      sessionId: 'agent-1',
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'steer', description: 'Guide' }]
      }
    })
  }
  await tick()
  if (advertise) {
    expect(session.options.readCommands()).toContainEqual(
      expect.objectContaining({ name: 'steer' })
    )
  }
  const prompts = () => agent.frames.filter((frame) => frame.method === 'session/prompt')
  const cancels = () => agent.frames.filter((frame) => frame.method === 'session/cancel')
  return { session, agent, settled, send, prompts, cancels }
}

it.each(['end_turn', 'cancelled'])(
  'keeps the primary Hermes request open until %s',
  async (stopReason) => {
    const { session, agent, settled, send, prompts, cancels } = await runningHermes()
    expect((await readAcpLiveOptions(session)).steering).toBe('inject')
    const text = 'Check both cases.\nKeep the examples.'
    send('follow-up', text)
    await tick()
    expect(prompts()).toHaveLength(2)
    const [primary, steer] = prompts()
    expect(steer.id).not.toBe(primary.id)
    expect(steer.params).toEqual({
      sessionId: 'agent-1',
      prompt: [{ type: 'text', text: `/steer ${text}` }]
    })
    agent.reply(steer, { stopReason: 'end_turn' })
    await tick()
    expect(settled).toContainEqual(
      expect.objectContaining({
        clientMessageId: 'follow-up',
        answeredInTurn: expect.objectContaining({ via: 'steer' })
      })
    )
    expect(session.turns.running).toBe(true)
    expect(cancels()).toHaveLength(0)
    if (stopReason === 'cancelled') {
      interruptAcpTurn(session)
      await tick()
      expect(cancels()).toHaveLength(1)
    }
    agent.reply(primary, { stopReason })
    await tick()
    expect(session.turns.running).toBe(false)
    expect(prompts()).toHaveLength(2)
  }
)

it('keeps interrupt and send when Hermes does not advertise steer', async () => {
  const { session, agent, send, prompts, cancels } = await runningHermes(false)
  expect((await readAcpLiveOptions(session)).steering).toBe('queue')
  send('follow-up', 'Next')
  await tick()
  expect(cancels()).toHaveLength(1)
  agent.reply(prompts()[0], { stopReason: 'cancelled' })
  await tick()
  expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: 'Next' }] })
  agent.reply(prompts()[1], { stopReason: 'end_turn' })
})

it('rejects hidden resets before prefixing and excludes commands, blank text and attachments', async () => {
  const { session, agent, prompts } = await runningHermes()
  for (const text of ['/reset', '/Reset', '\u0085\u001C\u001F\uFEFF/reset']) {
    expect(Array.isArray(await acpDispatchPrompt(message(text), session))).toBe(false)
    expect(acpSteerCommand(session, message(text))).toBeUndefined()
  }
  expect(
    acpSteerCommand(session, {
      ...message('mail'),
      from: {
        kind: 'agent',
        senders: [],
        orchestration: { message: 'mail-notice', mailbox: 'test', dispatchId: null, messages: [] }
      }
    })
  ).toBeUndefined()
  expect(
    acpSteerCommand(session, {
      ...message('agent send'),
      from: { kind: 'agent', senders: [], orchestration: null }
    })
  ).toBeDefined()
  expect(acpSteerCommand(session, message(' /help'))).toBeUndefined()
  expect(acpSteerCommand(session, message('\u001c '))).toBeUndefined()
  expect(
    acpSteerCommand(session, { ...message(''), blocks: [{ type: 'image-ref', path: 'photo.png' }] })
  ).toBeUndefined()
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
})

it('hides withheld Hermes commands in any case but keeps longer names', () => {
  const options = new AcpStructuredOptions(HERMES_LAUNCH_SPEC.dialect)
  options.adoptCommands(
    ['Reset', 'ResetNote', 'Resets'].map((name) => ({ name, description: name }))
  )
  expect(options.readCommands()?.map((command) => command.name)).toEqual(['ResetNote', 'Resets'])
})
