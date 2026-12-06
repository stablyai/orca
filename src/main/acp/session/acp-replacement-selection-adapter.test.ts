import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgyConversationBackend } from '../../antigravity/agy-conversation-backend'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpIsBackendReplacementReason } from './start/acp-session-reopen-failure'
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

function configFor(
  currentValue: string,
  models: readonly string[],
  effort?: { current: string; values: readonly string[] }
) {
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
    },
    ...(effort
      ? [
          {
            id: 'thought_level',
            category: 'thought_level',
            name: 'Effort',
            type: 'select' as const,
            currentValue: effort.current,
            options: effort.values.map((value) => ({ value, name: value }))
          }
        ]
      : [])
  ]
}

type Reopen = {
  /** The sign-in moves to an API key before the restart, so Orca replaces the session (session/new)
   *  instead of resuming it; otherwise it resumes one already marked replaced. */
  replacing?: boolean
  /** The agent answers a model write by keeping its own default. */
  ignoresModelWrites?: boolean
  /** The agent refuses a model write in its own words. */
  refusesModelWrites?: boolean
  /** The efforts each reopened agent offers, the first one running; agent 0 offered these plus high. */
  efforts?: readonly string[]
}

/** Agent 0 opens the chat on Neon; every later agent reopens it on a replaced backend listing `later`. */
async function chatReplacedOnto(later: readonly string[], reopen: Reopen = {}) {
  const base = acpLaunchSpecFor('antigravity')!
  // No real agy home: account preparation and sign-in proofs read it, and are not under test.
  const spec = {
    ...base,
    resumePreference: 'resume' as const,
    account: { ...base.account, prepare: undefined },
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined
  }
  const agents: AcpScriptedAgent[] = []
  let host: StructuredAgentSessionHost | undefined
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  let apiKey = false
  // As production resolves it: the chain head's handle and cursor, and the replacements it records.
  const resumeFromChain = () => {
    const chain = rig?.store.getRecord(HOST_TEST_SESSION)?.providerHandleChain ?? []
    const head = chain.at(-1)
    if (!head) {
      return null
    }
    return {
      sessionId: head.handle.nativeId,
      key: agentSessionProviderHandleKey(head.handle),
      cursor: head.handle.resumeCursor,
      mayBeUnsaved: async () => false,
      lossKeys: chain.flatMap(({ replaces }) =>
        replaces && acpIsBackendReplacementReason(replaces.reason) ? [replaces] : []
      )
    }
  }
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
      ...(apiKey ? { antigravityChatAuth: { method: 'gemini-api-key' as const } } : {}),
      resume: !id
        ? null
        : reopen.replacing
          ? resumeFromChain()
          : {
              sessionId: id,
              key: id,
              mayBeUnsaved: async () => false,
              lossKeys: [{ key: 'lost', reason: 'backend-changed' }]
            }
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
      const index = agents.length
      // Agent 0 runs Neon; a replaced backend starts on its own default, Pro.
      const listed = index === 0 ? [NEON, PRO] : later
      let current = index === 0 ? NEON : PRO
      const efforts = reopen.efforts && (index === 0 ? [...reopen.efforts, 'high'] : reopen.efforts)
      let effortNow = index === 0 ? 'high' : reopen.efforts?.[0]
      const config = () =>
        configFor(
          current,
          listed,
          efforts && effortNow ? { current: effortNow, values: efforts } : undefined
        )
      agent.on('initialize', (req) =>
        agent.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } },
          authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }]
        })
      )
      agent.on('authenticate', (frame) => agent.reply(frame, {}))
      agent.on('session/new', (frame) =>
        agent.reply(frame, {
          sessionId: index === 0 ? SESSION : `${SESSION}-${index}`,
          configOptions: config()
        })
      )
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions: config() }))
      agent.on('session/set_config_option', (frame) => {
        const { params } = frame
        const write = typeof params === 'object' && params !== null ? params : {}
        if (
          reopen.refusesModelWrites &&
          index > 0 &&
          'configId' in write &&
          write.configId === 'model'
        ) {
          agent.fail(frame, -32602, 'Invalid params', {
            details: 'Model not available on this key'
          })
          return
        }
        if ('configId' in write && write.configId === 'thought_level' && 'value' in write) {
          effortNow = String(write.value)
        }
        if (
          'configId' in write &&
          write.configId === 'model' &&
          'value' in write &&
          !(reopen.ignoresModelWrites && index > 0)
        ) {
          current = String(write.value)
        }
        agent.reply(frame, { configOptions: config() })
      })
      agents.push(agent)
      return new FakeAcpChild(input, options, agent)
    },
    // As production: a mid-session cursor change (a pick, a settled send) revises the saved handle.
    persistResumePoint: async ({ sessionId, fence, handle }) => {
      await rig!.store.updateRecord(sessionId, {
        kind: 'resume-point',
        args: { fence, handle, now: 1 }
      })
    },
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  const opened = rig
  disposals.push(async () => {
    await router.closeAll()
    await opened.dispose()
    agents.forEach((agent) => agent.close())
  })
  const fence = () => rig!.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  const send = (text: string, model?: string, effort?: string) =>
    rig!.send(text, undefined, {
      carried: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
      fence: fence()
    })
  const prompts = (agent: AcpScriptedAgent) =>
    agent.frames.filter((frame) => frame.method === PROMPT)

  // The first start runs on Neon and finishes its turn; then Orca restarts it.
  const first = send('Start with Neon.', NEON)
  expect(await first.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(prompts(agents[0]!)).toHaveLength(1))
  agents[0]!.reply(prompts(agents[0]!)[0]!, { stopReason: 'end_turn' })
  await eventually(async () => {
    const history = await rig!.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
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
  apiKey = true
  /** The model the chat's saved cursor still owes, if any. */
  const owed = () => {
    const cursor = rig!.store.getRecord(HOST_TEST_SESSION)?.providerHandleChain.at(-1)
      ?.handle.resumeCursor
    return readAgyConversationBackend(cursor)?.intendedModel
  }
  return { rig, agents, send, prompts, fence, owed, adapter }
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

const modelWrites = (agent: AcpScriptedAgent) =>
  agent.frames.filter(
    ({ method, params }) =>
      method === 'session/set_config_option' &&
      typeof params === 'object' &&
      params !== null &&
      'configId' in params &&
      params.configId === 'model'
  )

describe('a chat Orca replaces after its Antigravity sign-in changed, through the adapter', () => {
  it('opens a new session, pauses its first send, and still owes the model after a restart', async () => {
    const chat = await chatReplacedOnto([PRO], { replacing: true })
    const paused = chat.send('Continue with Neon.', NEON)
    await eventually(async () => {
      expect(await chat.rig.submission(paused.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: 'selectionUnavailableAfterSignInChange' }
      })
    })
    const replaced = chat.agents[1]!
    expect(replaced.frames.map(({ method }) => method)).toContain('session/new')
    expect(replaced.frames.map(({ method }) => method)).not.toContain('session/resume')
    expect(chat.prompts(replaced)).toHaveLength(0)
    expect(modelWrites(replaced)).toEqual([])
    await eventually(async () => expect(chat.owed()).toMatchObject({ model: NEON }))

    // Restarted, the first send carries no model: what it owes comes from the saved cursor alone.
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    const again = chat.send('Try again.')
    await eventually(async () => {
      expect(await chat.rig.submission(again.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: {
          kind: 'selectionUnavailableAfterSignInChange',
          selection: { which: 'model', model: NEON }
        }
      })
    })
    const restarted = chat.agents[2]!
    expect(restarted.frames.map(({ method }) => method)).toContain('session/resume')
    expect(chat.prompts(restarted)).toHaveLength(0)
    expect(modelWrites(restarted)).toEqual([])
  })

  it('keeps owing the model through its own write, and drops it on a person’s pick', async () => {
    const chat = await chatReplacedOnto([NEON, PRO], { replacing: true, ignoresModelWrites: true })
    const sent = chat.send('Continue with Neon.', NEON)
    await eventually(async () => {
      expect(await chat.rig.submission(sent.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: 'selectionUnavailableAfterSignInChange' }
      })
    })
    // Orca wrote Neon itself and the agent kept Pro: that write is not a pick.
    expect(modelWrites(chat.agents[1]!)).toHaveLength(1)
    expect(chat.prompts(chat.agents[1]!)).toHaveLength(0)
    await eventually(async () => expect(chat.owed()).toMatchObject({ model: NEON }))

    await chat.adapter.setOption({
      sessionId: HOST_TEST_SESSION,
      key: 'model',
      value: PRO,
      fence: chat.fence()
    })
    await eventually(async () => expect(chat.owed()).toBeUndefined())
  })

  it('records the agent’s own refusal on the paused send, for its Details', async () => {
    const chat = await chatReplacedOnto([NEON, PRO], { replacing: true, refusesModelWrites: true })
    const paused = chat.send('Continue with Neon.', NEON)
    await eventually(async () => {
      expect(await chat.rig.submission(paused.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: {
          kind: 'selectionUnavailableAfterSignInChange',
          detail: { audience: 'person', text: expect.stringContaining('Model not available') }
        }
      })
    })
    expect(chat.prompts(chat.agents[1]!)).toHaveLength(0)
  })
})

// Through the real host and queue, Retry of an effort-paused card pauses again until a pick. Every send
// here carries the chat's saved model (its record), so this is the judged path, not B2's effort-only
// one: that is proven by the unit tests in acp-replacement-selection.test.ts.
describe('an effort the new sign-in lacks: Retry pauses again until a pick', () => {
  it('pauses an effort-only send, and its Retry pauses again until a pick', async () => {
    const chat = await chatReplacedOnto([NEON, PRO], {
      replacing: true,
      efforts: ['low', 'medium']
    })
    const reopened = () => chat.agents[1]!
    // Settled on the replaced backend: the owed Neon is written back and the send runs, so nothing
    // is owed. (Each send also carries the chat's saved model, from its record.)
    const settled = chat.send('Continue.')
    await vi.waitFor(() => expect(chat.prompts(reopened())).toHaveLength(1))
    reopened().reply(chat.prompts(reopened())[0]!, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.rig.submission(settled.id)).toMatchObject({ dispatchState: 'accepted' })
    })
    await eventually(async () => expect(chat.owed()).toBeUndefined())
    // The chat's effort, which the new sign-in does not offer for Neon.
    const paused = chat.send('Make it thorough.', undefined, 'high')
    await eventually(async () => {
      expect(await chat.rig.submission(paused.id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: {
          kind: 'selectionUnavailableAfterSignInChange',
          selection: { which: 'effort', effort: 'High' }
        }
      })
    })
    expect(chat.prompts(reopened())).toHaveLength(1)
    await eventually(async () => expect(chat.owed()).toMatchObject({ model: NEON, effort: 'high' }))
    // Retry without a pick: the card kept no effort, and it still pauses instead of running medium.
    const retried = await chat.rig.sendNow(paused.id)
    const retryId = retried.ok ? retried.value.clientMessageId : ''
    await eventually(async () => {
      expect(await chat.rig.submission(retryId)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: 'selectionUnavailableAfterSignInChange', selection: { which: 'effort' } }
      })
    })
    const { journal } = await chat.rig.host.conversation(HOST_TEST_SESSION)
    await eventually(async () => {
      const returned = await journal.queuedMessages.returned()
      expect(returned.map(({ card }) => card.messageId)).toContain(paused.id)
      expect(
        returned.find(({ card }) => card.messageId === paused.id)?.card.returnedRejection?.kind
      ).toBe('selectionUnavailableAfterSignInChange')
    })
    expect(chat.prompts(reopened())).toHaveLength(1)
    const efforts = reopened().frames.filter(
      ({ method, params }) =>
        method === 'session/set_config_option' &&
        typeof params === 'object' &&
        params !== null &&
        'configId' in params &&
        params.configId === 'thought_level'
    )
    expect(efforts).toEqual([])
  })
})
