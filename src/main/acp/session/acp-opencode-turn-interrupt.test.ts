import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const EXTENSION = '_session/steering'
const MAIL_TEXT = 'Follow the coordinator instructions.'
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
let cleanup = async () => {}

afterEach(async () => {
  await cleanup()
  cleanup = async () => {}
})

async function openInterruptChat(provider: 'opencode2' | 'grok' | 'omp') {
  const spec = acpLaunchSpecFor(provider)!
  const providerSessionId = `ses_${provider}_interrupt`
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities:
        provider === 'omp' ? { sessionCapabilities: { resume: {} } } : { loadSession: true },
      ...(provider === 'omp'
        ? {
            agentInfo: { name: 'omp', title: 'omp', version: '19.1.0' },
            _meta: { steering: { supported: true } }
          }
        : {})
    })
  )
  agent.on('authenticate', (request) => agent.reply(request, {}))
  agent.on('session/new', (request) =>
    agent.reply(request, {
      sessionId: providerSessionId,
      ...(provider === 'omp'
        ? { models: { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] } }
        : {})
    })
  )
  if (provider === 'grok') {
    agent.on('_x.ai/subagent/cancel', (request) => agent.fail(request, -32601, 'Method not found'))
    agent.on('_x.ai/task/kill', (request) => agent.fail(request, -32601, 'Method not found'))
  }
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
      provider,
      agent: provider,
      providerHandle: undefined,
      accountHome:
        provider === 'opencode2'
          ? { kind: 'opencode', locator: { kind: 'unmanaged' } }
          : {
              variable: provider === 'omp' ? 'PI_CODING_AGENT_DIR' : 'GROK_HOME',
              path: join(tmpdir(), 'agent-home')
            }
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
  const turnId = (clientMessageId: string) =>
    spellProviderTimelineKey(providerSessionId, {
      source: 'provider',
      value: acpPromptTurnId(clientMessageId)
    })
  const mail = async () => {
    const result = await rig.send(MAIL_TEXT, 'queue-if-active', { internal: true, from: MAIL })
      .result
    if (!result.ok || !('queued' in result.value)) {
      throw new Error(`Expected a mail card: ${JSON.stringify(result)}`)
    }
    return result.value.queued.messageId
  }
  const submissions = async (draft: string) => {
    await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
    return (await journal.reads.input({ kind: 'linked-to', messageId: draft })).submissions
  }

  return { adapter, agent, rig, request, waitForItem, activeTurnId, turnId, mail, submissions }
}

describe('ACP turn-only interrupt', () => {
  it('cancels a busy OpenCode turn over session/cancel and keeps the chat usable', async () => {
    const chat = await openInterruptChat('opencode2')
    const send = chat.rig.send('Keep digging.')
    expect(await send.result).toMatchObject({ ok: true })
    const prompt = await chat.request(PROMPT)
    const turnId = await chat.activeTurnId()
    expect(turnId).toBeDefined()

    expect(chat.rig.host.mutations.supportsTurnInterrupt(HOST_TEST_SESSION)).toBe(true)
    const outcome = await chat.rig.host.mutations.interruptTurn(
      HOST_TEST_SESSION,
      chat.rig.host.currentWork,
      turnId
    )

    expect(outcome).toEqual({ cancelled: true, requestOnly: true, turnId })
    await chat.request(CANCEL)

    chat.agent.reply(prompt, { stopReason: 'cancelled' })
    await chat.waitForItem({
      kind: 'turn',
      userItemId: agentJournalSubmissionKey(send.id),
      state: 'interrupted'
    })

    // The provider process and its session outlive the cancelled turn.
    await eventually(async () => {
      expect((await chat.rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(false)
    })
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    expect(chat.rig.host.hasSession(HOST_TEST_SESSION)).toBe(true)
    expect(
      await chat.rig.host.mutations.interruptTurn(
        HOST_TEST_SESSION,
        chat.rig.host.currentWork,
        turnId
      )
    ).toEqual({ cancelled: false, refusal: { turnNotRunning: true } })

    const next = chat.rig.send('Carry on from here.')
    expect(await next.result).toMatchObject({ ok: true })
    await chat.request(PROMPT, 1)
  })

  it('refuses a stale named Grok turn while the newer prompt has no journal turn yet', async () => {
    const chat = await openInterruptChat('grok')
    const first = chat.rig.send('Finish the first prompt.')
    expect(await first.result).toMatchObject({ ok: true })
    const firstPrompt = await chat.request(PROMPT)
    expect(await chat.activeTurnId()).toBeUndefined()
    chat.agent.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForItem({
      kind: 'turn',
      userItemId: agentJournalSubmissionKey(first.id),
      state: 'completed'
    })

    const second = chat.rig.send('Run the newer prompt.')
    expect(await second.result).toMatchObject({ ok: true })
    const secondPrompt = await chat.request(PROMPT, 1)
    expect(await chat.activeTurnId()).toBeUndefined()
    const staleTurnId = chat.turnId(first.id)

    for (const cancel of [chat.adapter.cancelTurn, chat.adapter.interruptTurn!]) {
      await expect(
        cancel({ sessionId: HOST_TEST_SESSION, turnId: staleTurnId, fence: 1 })
      ).resolves.toEqual({ cancelled: false, refusal: { turnNotRunning: true } })
    }
    expect(chat.agent.frames.filter((frame) => frame.method === CANCEL)).toEqual([])

    const liveTurnId = chat.turnId(second.id)
    await expect(
      chat.adapter.interruptTurn!({
        sessionId: HOST_TEST_SESSION,
        turnId: liveTurnId,
        fence: 1
      })
    ).resolves.toEqual({ cancelled: true, requestOnly: true, turnId: liveTurnId })
    await chat.request(CANCEL)
    chat.agent.reply(secondPrompt, { stopReason: 'cancelled' })
  })

  it('delivers OMP mail waiting for the next prompt after a turn-only interrupt', async () => {
    const chat = await openInterruptChat('omp')
    expect(await chat.rig.send('Keep working.').result).toMatchObject({ ok: true })
    const first = await chat.request(PROMPT)
    const draft = await chat.mail()
    const steer = await chat.request(EXTENSION)
    chat.agent.reply(steer, { outcome: 'promptRequired', queue: 'steering' })
    expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'pending' }])

    const turnId = await chat.activeTurnId()
    expect(turnId).toBeDefined()
    await expect(
      chat.rig.host.mutations.interruptTurn(HOST_TEST_SESSION, chat.rig.host.currentWork, turnId)
    ).resolves.toEqual({ cancelled: true, requestOnly: true, turnId })
    await chat.request(CANCEL)
    expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'pending' }])

    chat.agent.reply(first, { stopReason: 'cancelled' })
    const next = await chat.request(PROMPT, 1)
    expect(next.params).toMatchObject({ prompt: [{ type: 'text', text: MAIL_TEXT }] })
    chat.agent.reply(next, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })
})
