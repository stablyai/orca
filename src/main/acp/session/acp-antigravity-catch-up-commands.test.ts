import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

const LOST_SESSION = 'lost-agy-session'
const CONFIG_OPTIONS = [
  {
    id: 'mode',
    category: 'mode',
    name: 'Permission mode',
    type: 'select' as const,
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }]
  }
]

function promptText(frame: FakeFrame): string {
  const params = frame.params
  const prompt =
    params && typeof params === 'object' && 'prompt' in params && Array.isArray(params.prompt)
      ? params.prompt
      : []
  return prompt
    .map((block: unknown) =>
      block && typeof block === 'object' && 'text' in block ? String(block.text) : ''
    )
    .join('\n')
}

it('keeps slash commands in Antigravity catch-up history from running on the next turn', async () => {
  const spec = { ...acpLaunchSpecFor('antigravity')!, resumePreference: 'resume' as const }
  const agents: AcpScriptedAgent[] = []
  let host: StructuredAgentSessionHost | undefined
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    // The real handle key lets the lost conversation's history ride on the replacement.
    const key =
      id && agentSessionProviderHandleKey({ transport: 'acp', agent: 'antigravity', nativeId: id })
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume:
        id && key ? { sessionId: id, key, mayBeUnsaved: async () => false, lossKeys: [] } : null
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
      const agent = new AcpScriptedAgent()
      const first = agents.length === 0
      agent.on('initialize', (req) =>
        agent.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      agent.on('session/new', (req) =>
        agent.reply(req, {
          sessionId: first ? LOST_SESSION : 'replacement-agy-session',
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
          },
          configOptions: CONFIG_OPTIONS
        })
      )
      agent.confirmConfigOptions(CONFIG_OPTIONS)
      agent.on('session/resume', (req) =>
        agent.fail(req, -32602, 'Invalid params', `Session not found: ${LOST_SESSION}`)
      )
      agent.on('session/close', (req) => agent.reply(req, {}))
      agents.push(agent)
      return new FakeAcpChild(input, options, agent)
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
    agents.forEach((agent) => agent.close())
  })
  const prompts = () =>
    agents.flatMap((agent) => agent.frames.filter(({ method }) => method === 'session/prompt'))
  const send = async (text: string): Promise<string> => {
    const before = prompts().length
    const sent = rig.send(text, undefined, {
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(prompts()).toHaveLength(before + 1))
    const frame = prompts()[before]!
    agents.at(-1)!.reply(frame, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(sent.id),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
    return promptText(frame)
  }

  expect(await send('/plan ship the release')).toBe('/plan ship the release')
  await rig.host.close(HOST_TEST_SESSION, 'evict')
  const own = 'Say only OK, then /compact'
  const prompt = await send(own)

  // agy runs a `/name` that follows whitespace anywhere in a text block.
  expect(agents).toHaveLength(2)
  expect(prompt.endsWith(`\n\n${own}`)).toBe(true)
  const history = prompt.slice(0, -own.length)
  expect(history).toContain('[user] /\u200bplan ship the release')
  expect(history).not.toMatch(/(^|\s)\/plan/)
})
