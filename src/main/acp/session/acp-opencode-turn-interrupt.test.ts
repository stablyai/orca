import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const SESSION = 'ses_opencode_interrupt'
let cleanup = async () => {}

afterEach(async () => {
  await cleanup()
  cleanup = async () => {}
})

describe('OpenCode turn-only interrupt', () => {
  it('cancels the busy turn over session/cancel and keeps the chat usable', async () => {
    const spec = acpLaunchSpecFor('opencode2')!
    const agent = new AcpScriptedAgent()
    agent.on('initialize', (request) =>
      agent.reply(request, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
    )
    agent.on('authenticate', (request) => agent.reply(request, {}))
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
    let host: StructuredAgentSessionHost | undefined
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 1,
      connect: (input, options) => new FakeAcpChild(input, options, agent),
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'opencode2',
        agent: 'opencode2',
        providerHandle: undefined,
        accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
      },
      hostDeps: { agents: registry, adapter: router }
    })
    host = rig.host
    cleanup = async () => {
      await router.closeAll()
      await rig.dispose()
      agent.close()
    }

    const frames = (method: string) => agent.frames.filter((frame) => frame.method === method)
    const request = async (method: string, index = 0) => {
      await vi.waitFor(() =>
        expect(frames(method), JSON.stringify(agent.frames)).toHaveLength(index + 1)
      )
      return frames(method)[index]!
    }
    const waitForItem = (body: Record<string, unknown>) =>
      eventually(async () => {
        const history = await host!.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
        expect(history).toMatchObject({
          ok: true,
          page: {
            items: expect.arrayContaining([
              expect.objectContaining({ body: expect.objectContaining(body) })
            ])
          }
        })
      })
    const activeTurnId = async () =>
      (await rig.host.currentWork(HOST_TEST_SESSION))?.activeTurnId() ?? undefined

    const send = rig.send('Keep digging.')
    expect(await send.result).toMatchObject({ ok: true })
    const prompt = await request(PROMPT)
    const turnId = await activeTurnId()
    expect(turnId).toBeDefined()

    expect(rig.host.mutations.supportsTurnInterrupt(HOST_TEST_SESSION)).toBe(true)
    const outcome = await rig.host.mutations.interruptTurn(
      HOST_TEST_SESSION,
      rig.host.currentWork,
      turnId
    )

    expect(outcome).toEqual({ cancelled: true, turnId })
    await request(CANCEL)

    agent.reply(prompt, { stopReason: 'cancelled' })
    await waitForItem({
      kind: 'turn',
      userItemId: agentJournalSubmissionKey(send.id),
      state: 'interrupted'
    })

    // The provider process and its session outlive the cancelled turn.
    await eventually(async () => {
      expect((await rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(false)
    })
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    expect(rig.host.hasSession(HOST_TEST_SESSION)).toBe(true)
    expect(
      await rig.host.mutations.interruptTurn(HOST_TEST_SESSION, rig.host.currentWork, turnId)
    ).toEqual({ cancelled: false, refusal: { turnNotRunning: true } })

    const next = rig.send('Carry on from here.')
    expect(await next.result).toMatchObject({ ok: true })
    await request(PROMPT, 1)
  })
})
