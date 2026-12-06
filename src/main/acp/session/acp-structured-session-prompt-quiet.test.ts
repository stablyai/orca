import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const SESSION = 'native-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

it('settles a quiet post-reply turn as completed, recycles the hung child, and resumes cleanly for the next prompt', async () => {
  const spec = {
    ...CURSOR_LAUNCH_SPEC,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    resumePreference: 'resume' as const
  }
  const agentsList: AcpScriptedAgent[] = []
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (request) =>
      next.reply(request, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    next.on('session/new', (request) => next.reply(request, { sessionId: SESSION }))
    next.on('session/resume', (request) => next.reply(request, { sessionId: SESSION }))
    agentsList.push(next)
    return next
  }
  const firstAgent = makeAgent()
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const nativeId = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: nativeId
        ? { sessionId: nativeId, key: nativeId, mayBeUnsaved: async () => false, lossKeys: [] }
        : null
    }
  }
  let host: StructuredAgentSessionHost | undefined
  let connectCount = 0
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    promptReplyQuietMs: 40,
    connect: (input, connectOptions) =>
      new FakeAcpChild(input, connectOptions, connectCount++ === 0 ? firstAgent : makeAgent()),
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'cursor',
      agent: 'cursor',
      providerHandle: undefined,
      accountHome: { variable: 'CURSOR_CONFIG_DIR', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agentsList.forEach((scripted) => scripted.close())
  })

  const request = async (method: string, index = 0, target = firstAgent) => {
    const frames = () => target.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames().length).toBeGreaterThan(index))
    return frames()[index]!
  }

  const firstSend = rig.send('Keep working.')
  await firstSend.result
  await request(PROMPT)

  for (const update of [
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All set.' } },
    { sessionUpdate: 'usage_update', used: 120, size: 1000 }
  ]) {
    firstAgent.notify('session/update', { sessionId: SESSION, update })
  }

  await eventually(async () => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history.ok && history.page.items).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          kind: 'turn',
          userItemId: agentJournalSubmissionKey(firstSend.id),
          state: 'completed'
        })
      })
    )
  })

  const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
  expect(
    history.ok &&
      history.page.items.some(
        (item) =>
          item.body.kind === 'status' &&
          item.body.tone === 'error' &&
          item.body.failure?.kind === 'providerExited'
      )
  ).toBe(false)

  const followUp = 'Next question after quiet recovery.'
  const followUpSend = rig.send(followUp)
  expect(await followUpSend.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(agentsList).toHaveLength(2))
  const second = agentsList[1]!
  await request('session/resume', 0, second)
  const secondPrompt = await request(PROMPT, 0, second)
  expect(secondPrompt.params).toEqual({
    sessionId: SESSION,
    prompt: [{ type: 'text', text: followUp }]
  })
  second.reply(secondPrompt, { stopReason: 'end_turn' })
  await eventually(async () => {
    const nextHistory = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(nextHistory.ok && nextHistory.page.items).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          kind: 'turn',
          userItemId: agentJournalSubmissionKey(followUpSend.id),
          state: 'completed'
        })
      })
    )
  })
})
