import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

// The production dispatch: a chat reopened after its Antigravity sign-in changed, through the real
// adapter, host and journal, where only the agent is scripted.
const SESSION = 'native-antigravity-session'
const PROMPT = 'session/prompt'
const NEON = 'gemini-4-neon'
const PRO = 'gemini-3.1-pro'

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function configFor(currentValue: string, models: readonly string[]) {
  return [
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select' as const,
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    },
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue,
      options: models.map((value) => ({ value, name: value }))
    }
  ]
}

/** Agent 0 opens the chat on Neon; every later agent reopens it on a replaced backend listing `later`. */
async function chatReplacedOnto(later: readonly string[]) {
  const base = acpLaunchSpecFor('antigravity')!
  // No real agy home: the account preparation that reads it is not what this test is about.
  const spec = {
    ...base,
    resumePreference: 'resume' as const,
    account: { ...base.account, prepare: undefined }
  }
  const agents: AcpScriptedAgent[] = []
  let host: StructuredAgentSessionHost | undefined
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: id
        ? {
            sessionId: id,
            key: id,
            mayBeUnsaved: async () => false,
            lossKeys: [{ key: 'lost', reason: 'backend-changed' }]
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
      const agent = new AcpScriptedAgent()
      const configOptions =
        agents.length === 0 ? configFor(NEON, [NEON, PRO]) : configFor(PRO, later)
      agent.on('initialize', (req) =>
        agent.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
      agent.on('session/set_config_option', (frame) => {
        const value =
          typeof frame.params === 'object' && frame.params && 'value' in frame.params
            ? String(frame.params.value)
            : PRO
        agent.reply(frame, { configOptions: configFor(value, later) })
      })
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
  const send = (text: string, model: string) =>
    rig.send(text, undefined, {
      carried: { model },
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const prompts = (agent: AcpScriptedAgent) =>
    agent.frames.filter((frame) => frame.method === PROMPT)

  // The first start runs on Neon and finishes its turn; then Orca restarts it.
  const first = send('Start with Neon.', NEON)
  expect(await first.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(prompts(agents[0]!)).toHaveLength(1))
  agents[0]!.reply(prompts(agents[0]!)[0]!, { stopReason: 'end_turn' })
  await eventually(async () => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history).toMatchObject({
      ok: true,
      page: {
        items: expect.arrayContaining([
          expect.objectContaining({
            body: expect.objectContaining({
              kind: 'turn',
              userItemId: agentJournalSubmissionKey(first.id),
              state: 'completed'
            })
          })
        ])
      }
    })
  })
  await rig.host.close(HOST_TEST_SESSION, 'evict')
  return { rig, agents, send, prompts }
}

describe('a chat reopened after its Antigravity sign-in changed, through the adapter', () => {
  it('pauses before the prompt when the new sign-in does not list its model', async () => {
    const chat = await chatReplacedOnto([PRO])
    const paused = chat.send('Continue with Neon.', NEON)
    await eventually(async () => {
      expect(await chat.rig.submission(paused.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: {
          kind: 'selectionUnavailableAfterSignInChange',
          selection: { which: 'model', model: NEON }
        }
      })
    })
    const reopened = chat.agents[1]!
    expect(chat.prompts(reopened)).toHaveLength(0)
    // Nothing wrote the default or any model over it.
    expect(
      reopened.frames.filter(
        ({ method, params }) =>
          method === 'session/set_config_option' &&
          typeof params === 'object' &&
          params !== null &&
          'configId' in params &&
          params.configId === 'model'
      )
    ).toEqual([])
  })

  it('writes the model back and dispatches the prompt when the new sign-in lists it', async () => {
    const chat = await chatReplacedOnto([NEON, PRO])
    const sent = chat.send('Continue with Neon.', NEON)
    const reopened = () => chat.agents[1]!
    await vi.waitFor(() => expect(chat.prompts(reopened())).toHaveLength(1))
    const methods = reopened().frames.map(({ method }) => method)
    expect(methods.indexOf('session/set_config_option')).toBeLessThan(methods.indexOf(PROMPT))
    reopened().reply(chat.prompts(reopened())[0]!, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.rig.submission(sent.id)).toMatchObject({ dispatchState: 'accepted' })
    })
  })
})
