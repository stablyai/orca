import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const PROMPT = 'session/prompt'
const SESSION = 'native-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat() {
  const base = acpLaunchSpecFor('antigravity')!
  const spec = { ...base, account: { ...base.account, prepare: undefined } }
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (req) =>
    agent.reply(req, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {} } })
  )
  const modeConfig = (currentValue: string) => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue,
      options: [
        { value: 'default', name: 'Ask' },
        { value: 'accept-edits', name: 'Accept Edits' }
      ]
    }
  ]
  agent.on('session/new', (req) =>
    agent.reply(req, {
      sessionId: SESSION,
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
      },
      configOptions: modeConfig('default')
    })
  )
  agent.on('session/set_config_option', (req) =>
    agent.reply(req, { configOptions: modeConfig('default') })
  )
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
    connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, agent),
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  })
  const request = async (method: string, index = 0) => {
    const frames = () => agent.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(agent.frames)).toHaveLength(index + 1))
    return frames()[index]!
  }
  const send = rig.send('Keep working.')
  expect(await send.result).toMatchObject({ ok: true })
  const first = await request(PROMPT)
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })
  return {
    agent,
    first,
    request,
    async showToolCall(toolCallId: string) {
      agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate: 'tool_call', toolCallId, title: 'Run ls', status: 'pending' }
      })
      await vi.waitFor(async () => {
        const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
        expect(history.ok && history.page.items.some(({ body }) => body.kind === 'tool-call')).toBe(
          true
        )
      })
    },
    async mail() {
      const result = await rig.send('Coordinator mail.', 'queue-if-active', {
        internal: true,
        from: MAIL
      }).result
      if (!result.ok || !('queued' in result.value)) {
        throw new Error(`Expected queued mail: ${JSON.stringify(result)}`)
      }
      return result.value.queued.messageId
    },
    submissions: async (draft: string) => {
      await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
      return (await journal.reads.input({ kind: 'linked-to', messageId: draft })).submissions
    },
    ask: (id: number) =>
      agent.request(id, 'session/request_permission', {
        sessionId: SESSION,
        toolCall: { toolCallId: `call-${id}`, title: 'Run ls' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
        ]
      }),
    askQuestion: (id: number, toolCallId: string) =>
      agent.request(id, 'elicitation/create', {
        sessionId: SESSION,
        mode: 'form',
        message: 'The agent has a question.',
        toolCallId,
        requestedSchema: {
          type: 'object',
          properties: {
            color: {
              type: 'string',
              title: 'Color',
              oneOf: [
                { const: 'blue', title: 'Blue' },
                { const: 'green', title: 'Green' }
              ]
            }
          },
          required: ['color']
        }
      }),
    async waitForPendingCard(kind: 'approval' | 'question') {
      return vi.waitFor(async () => {
        const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
        const found = history.ok
          ? history.page.items.find(
              ({ body }) => body.kind === kind && body.resolution.state === 'pending'
            )
          : undefined
        expect(found).toBeDefined()
        return found!
      })
    },
    async answerCard(kind: 'approval' | 'question', card: { itemId: string; revision: number }) {
      const fields = {
        itemId: card.itemId,
        expectedRevision: card.revision,
        optionId: kind === 'question' ? 'o1' : 'allow'
      }
      const answer = await rig.host.mutations.respondToPrompt(QUEUED_RIG_CALLER, {
        envelope: rig.envelope(fields, `agentSession.respondTo:${kind}`, hostTestOperationId()),
        kind,
        ...fields
      })
      expect(answer).toMatchObject({ ok: true })
    }
  }
}

it.each(['approval', 'question'] as const)(
  'writes the %s answer to the agent before retrying a waiting-refused Antigravity steer',
  async (kind) => {
    const chat = await openAntigravityChat()
    await chat.showToolCall('call-101')
    const mailId = await chat.mail()
    const steer = await chat.request(PROMPT, 1)
    const asked = kind === 'approval' ? chat.ask(101) : chat.askQuestion(101, 'call-101')
    const card = await chat.waitForPendingCard(kind)

    chat.agent.fail(
      steer,
      -32603,
      `Can't add this prompt to session ${SESSION}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(chat.agent.frames.filter((frame) => frame.method === PROMPT)).toHaveLength(2)

    await chat.answerCard(kind, card)
    await asked
    const retry = await chat.request(PROMPT, 2)
    const answerIndex = chat.agent.frames.findIndex(
      (frame) => frame.id === 101 && frame.method === undefined
    )
    const retryIndex = chat.agent.frames.indexOf(retry)
    expect(answerIndex).toBeGreaterThan(-1)
    expect(retryIndex).toBeGreaterThan(answerIndex)

    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    chat.agent.reply(retry, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(mailId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  }
)
