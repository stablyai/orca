import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'

/** One Antigravity chat through the real host and ACP adapter; every start spawns a scripted agent
 *  `configure` sets up, which can end its own process through `child`. */
export async function openAntigravityChat(
  disposals: (() => Promise<void>)[],
  configure: (agent: AcpScriptedAgent, index: number, child: () => FakeAcpChild) => void,
  spec: AcpLaunchSpec = { ...acpLaunchSpecFor('antigravity')!, resumePreference: 'resume' }
) {
  const agents: AcpScriptedAgent[] = []
  const children: FakeAcpChild[] = []
  let host: StructuredAgentSessionHost | undefined
  const launch = async (input?: {
    identity?: { providerHandle?: AgentSessionProviderHandle | null }
  }) => {
    const handle = input?.identity?.providerHandle
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: handle
        ? {
            sessionId: handle.nativeId,
            key: agentSessionProviderHandleKey(handle),
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    }
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1_000,
    connect: (input, options) => {
      const next = new AcpScriptedAgent()
      const index = agents.length
      next.on('initialize', (req) =>
        next.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      configure(next, index, () => children[index]!)
      agents.push(next)
      const child = new FakeAcpChild(input, options, next)
      children.push(child)
      return child
    },
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })
  const request = async (target: AcpScriptedAgent, method: string, index = 0) => {
    const frames = () => target.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(target.frames)).toHaveLength(index + 1))
    return frames()[index]!
  }
  const send = (text: string, model: string, effort?: string) =>
    rig.send(text, undefined, {
      carried: { model, ...(effort ? { effort } : {}) },
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const finishTurn = async (target: AcpScriptedAgent, messageId: string) => {
    const prompt = await request(target, PROMPT)
    target.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(messageId),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
  }
  return { rig, agents, children, request, send, finishTurn }
}
