import { afterEach, expect, it } from 'vitest'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { optionRefreshHost } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-option-refresh.test-fixture'
import { settleStructuredAgentSessionOptionsReported } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-started'
import { structuredAgentSessionStatusSummary } from '../../native-chat/agent-session-wire/observations/structured-agent-session-status-summary'
import { structuredStatusSummariesEqual } from '../../native-chat/agent-session-wire/observations/structured-agent-session-status-summary-equality'
import { structuredAgentSessionOptionStamp } from '../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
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
  const { session, agent, steps, settled, lifecycleEvents } = await acquireScriptedAcpRun({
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
  return { session, agent, steps, settled, lifecycleEvents, send, prompts, cancels }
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

it('offers injection and publishes a new option stamp only while live Hermes commands include steer', async () => {
  const { session, agent, prompts, lifecycleEvents } = await runningHermes(false)
  const definition = acpStructuredAgentDefinition(HERMES_LAUNCH_SPEC)
  const host = optionRefreshHost({ provider: 'hermes', options: {}, definition })
  expect((await host.read()).steering).toBe('queue')
  const child = { phase: 'ready' as const, fence: 1, generation: 'g1' }
  const hostSession = {
    params: {
      location: {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: 'ws-1',
        workspaceKind: 'folder' as const
      },
      provider: 'hermes' as const
    },
    child
  }
  const summaryOf = () =>
    structuredAgentSessionStatusSummary({
      sessionId: 'chat-1',
      session: hostSession,
      lastActivityAt: 1,
      record: null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: summary builder reads only state.summary here.
      state: { summary: { status: 'working', latestPrompt: 'Keep working' } } as never,
      stopping: false,
      childWork: {},
      namingFailure: undefined,
      now: () => 1
    })
  const summaries: ReturnType<typeof summaryOf>[] = [summaryOf()]
  const publish = async () => {
    const reported = lifecycleEvents.find((event) => event.type === 'options-reported')
    if (!reported) {
      return
    }
    await settleStructuredAgentSessionOptionsReported(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ready-child options-reported only reads sessions, publishStatus, and store.getRecord.
      {
        deps: { store: { getRecord: () => null }, logger: { warn: () => {} }, agents: {} },
        sessions: new Map([['chat-1', hostSession]]),
        serialize: async (_id: string, task: () => Promise<unknown>) => task(),
        now: () => 1,
        publishStatus: () => summaries.push(summaryOf()),
        runtimeState: { startupAttempts: {}, acquireAborts: {} },
        wakeDelivery: async () => {}
      } as never,
      reported
    )
  }
  const advertiseCommands = async (names: string[]) => {
    lifecycleEvents.length = 0
    agent.notify('session/update', {
      sessionId: 'agent-1',
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: names.map((name) => ({ name, description: 'Command' }))
      }
    })
    await tick()
    await publish()
    host.live = await readAcpLiveOptions(session)
    return (await host.read()).steering
  }

  expect(await advertiseCommands(['help'])).toBe('queue')
  expect(summaries).toHaveLength(1)

  expect(await advertiseCommands(['steer'])).toBe('inject')
  expect(summaries).toHaveLength(2)
  expect(structuredStatusSummariesEqual(summaries[0]!, summaries[1]!)).toBe(false)
  expect(structuredAgentSessionOptionStamp(summaries[1])).not.toBe(
    structuredAgentSessionOptionStamp(summaries[0])
  )

  expect(await advertiseCommands(['help'])).toBe('queue')
  expect(summaries).toHaveLength(3)
  expect(structuredStatusSummariesEqual(summaries[1]!, summaries[2]!)).toBe(false)
  expect(structuredAgentSessionOptionStamp(summaries[2])).toBe(
    structuredAgentSessionOptionStamp(summaries[0])
  )
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
})

it.each([
  ['standalone', 'Check the index.\u0085', 'Check the index.'],
  ['gateway', '🙂'.repeat(81), `${'🙂'.repeat(80)}...\n`]
])('absorbs only the in-flight Hermes %s receipt', async (_, text, preview) => {
  const { agent, steps, send, prompts } = await runningHermes()
  const chunk = (value: string) =>
    agent.notify('session/update', {
      sessionId: 'agent-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } }
    })
  const receipt = `⏩ Steer queued for the active turn: ${preview}`
  send('follow-up', text)
  await tick()
  const prose = '⏩ Steer queued for the active turn: another example'
  chunk('Still working. ')
  chunk(prose)
  chunk(receipt)
  agent.reply(prompts()[1], { stopReason: 'end_turn' })
  chunk(' Quoted: ')
  chunk(receipt)
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
  await tick()
  expect(steps).toContainEqual(
    expect.objectContaining({
      resolution: expect.objectContaining({
        kind: 'text-snapshot',
        final: true,
        body: expect.objectContaining({
          role: 'assistant',
          blocks: [{ type: 'text', text: `Still working. ${prose} Quoted: ${receipt}` }]
        })
      })
    })
  )
})
