import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'ses_opencode_steering'
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const STEER = '_session/steering'
let cleanup = async () => {}

afterEach(async () => {
  vi.useRealTimers()
  await cleanup()
  cleanup = async () => {}
})

async function openOpenCodeChat() {
  const spec = acpLaunchSpecFor('opencode')!
  const agent = new AcpScriptedAgent()
  let host: StructuredAgentSessionHost | undefined
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities: {},
      _meta: { steering: { supported: true } }
    })
  )
  agent.on('session/new', (request) => agent.reply(request, { sessionId: SESSION }))
  const launch = async () => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1,
    connect: (input, options) => new FakeAcpChild(input, options, agent),
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'opencode',
      agent: 'opencode',
      providerHandle: undefined,
      accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  cleanup = async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  }
  const exchanged = () =>
    agent.frames.filter(({ method }) => [PROMPT, CANCEL, STEER].includes(method ?? ''))
  const frame = async (index: number) => {
    await vi.waitFor(() => expect(exchanged()).toHaveLength(index + 1))
    return exchanged()[index]!
  }
  return { rig, agent, adapter, exchanged, frame }
}

it.each(['promptRequired', 'failed', 'rpc-error'])(
  'holds a steer refused with %s for the next prompt without cancelling the turn',
  async (refusal) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { rig, agent, exchanged, frame } = await openOpenCodeChat()
    expect(await rig.send('Keep working.').result).toMatchObject({ ok: true })
    const first = await frame(0)
    expect(await rig.send('Also check this.').result).toMatchObject({ ok: true })
    const steer = await frame(1)
    if (refusal === 'rpc-error') {
      agent.fail(steer, -32602, 'Invalid params')
    } else {
      agent.reply(steer, { outcome: refusal })
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(exchanged().map(({ method }) => method)).toEqual([PROMPT, STEER])

    agent.reply(first, { stopReason: 'end_turn' })
    const next = await frame(2)
    expect(next).toMatchObject({
      method: PROMPT,
      params: { prompt: [{ type: 'text', text: 'Also check this.' }] }
    })
    agent.reply(next, { stopReason: 'end_turn' })
  }
)

it('holds a slash command for the next prompt while plain text joins the running turn', async () => {
  const { rig, agent, adapter, exchanged, frame } = await openOpenCodeChat()
  const send = async (text: string) =>
    expect(await rig.send(text).result).toMatchObject({ ok: true })
  const words = (text: string) => ({ sessionId: SESSION, prompt: [{ type: 'text', text }] })

  await send('Keep working.')
  const first = await frame(0)
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'review', description: 'Review changes' }]
    }
  })
  await vi.waitFor(() =>
    expect(adapter.readCommands(HOST_TEST_SESSION)).toMatchObject([{ name: 'review' }])
  )

  await send('/unlisted stays plain text')
  const steer = await frame(1)
  expect(steer).toMatchObject({ method: STEER, params: words('/unlisted stays plain text') })
  agent.reply(steer, { outcome: 'injected' })
  await vi.waitFor(() => expect(adapter.steeringMode?.(HOST_TEST_SESSION)).toBe('inject'))

  await send('/review src')
  await vi.waitFor(async () => {
    const page = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages).toMatchObject([
      { state: 'waiting', body: { blocks: [{ type: 'text', text: '/review src' }] } }
    ])
  })
  expect(exchanged()).toHaveLength(2)
  expect(await rig.journal().reads.pendingSubmissions()).toHaveLength(0)

  agent.reply(first, { stopReason: 'end_turn' })
  const next = await frame(2)
  expect(next).toMatchObject({ method: PROMPT, params: words('/review src') })
  agent.reply(next, { stopReason: 'end_turn' })
})
