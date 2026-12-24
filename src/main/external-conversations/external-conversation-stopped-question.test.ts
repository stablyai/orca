// What a chat app is told when a question the agent waits on goes away. The Claude adapter, chat
// host, journal, status row, pane watch and connector seam are real; only Claude's process is scripted.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionPromptQuestions } from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { AgentTransitionDetector } from '../agent-hooks/observations/agent-transition-detector'
import { dispatchDelivery } from '../connector-cloud/connector-deliveries'
import {
  hostTestAttachParams,
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as CHAT
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
// The host loads this on first use, which would spend the first case's time on it.
import '../runtime/agent-session/installation/structured-agent-session-host-assembly'
import { ensureTestStructuredAgentSessionHost } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from '../runtime/agent-session/installation/structured-agent-session-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  callerFor,
  chatPaneKey,
  envelope,
  type ConversationChat
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'

const PANE = chatPaneKey(CHAT)
const WAIT = { timeout: 10_000 }
const THREAD = { source: 'slack' as const, externalId: 'T1:C1:1712.000100:UBOT' }

let cleanup: (() => Promise<void>)[] = []
beforeEach(() => {
  cleanup = []
})
afterEach(async () => {
  for (const run of cleanup.toReversed()) {
    await run()
  }
})

/** Claude's process: asks one question per message. */
// Between Claude withdrawing the question and ending the turn; the app then reads as working.
const STOP_GAP_MS = 60

type ClaudePlan = {
  /** Once the test says `go`: withdraws the question and works on, or dies. */
  onGo?: 'withdraw' | 'die'
}

function scriptedClaude(plan: ClaudePlan, goPath: string, askPath: string): string {
  return `
const { existsSync, rmSync } = require('node:fs')
const GO = ${JSON.stringify(goPath)}
const ASK = ${JSON.stringify(askPath)}
const plan = ${JSON.stringify(plan)}
const at = process.argv.findIndex((arg) => arg === '--session-id' || arg === '--resume')
const named = process.argv.find((arg) => /^--(session-id|resume)=/.test(arg))
const session = named ? named.split('=')[1] : process.argv[at + 1]
let id = 0
let asked = ''
const emit = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const usage = { input_tokens: 1, output_tokens: 1 }
const withdraw = () => emit({ type: 'control_cancel_request', request_id: asked })
const work = () => {
  const uuid = 'work-' + ++id
  emit({ type: 'assistant', session_id: session, uuid, parent_tool_use_id: null, message: {
    id: uuid, role: 'assistant', type: 'message', model: 'claude-sonnet-5',
    content: [{ type: 'tool_use', id: 'tool-' + uuid, name: 'Bash', input: { command: 'ls' } }],
    stop_reason: 'tool_use', stop_sequence: null, usage } })
}
const endTurn = (subtype) => emit({ type: 'result', subtype, session_id: session,
  uuid: 'result-' + ++id, is_error: false, ...(subtype === 'success' ? { result: 'Done' } : { errors: [] }),
  duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage, modelUsage: {},
  permission_denials: [] })
const ask = () => {
  asked = 'ask-' + process.pid + '-' + ++id
  const input = { questions: [{ question: 'Which tree?', header: 'Tree', multiSelect: false,
    options: [{ label: 'Birch', description: 'white' }, { label: 'Cedar', description: 'red' }] }] }
  emit({ type: 'control_request', request_id: asked, request: { subtype: 'can_use_tool',
    tool_name: 'AskUserQuestion', tool_use_id: 'tool-' + asked, input } })
  if (!plan.onGo) return
  const poll = setInterval(() => {
    if (!existsSync(GO)) return
    clearInterval(poll)
    if (plan.onGo === 'die') { rmSync(GO); process.exit(1) }
    withdraw()
    work()
  }, 5)
}
let pending = ''
process.stdin.on('data', (bytes) => {
  pending += bytes
  for (let end = pending.indexOf('\\n'); end !== -1; end = pending.indexOf('\\n')) {
    const frame = JSON.parse(pending.slice(0, end))
    pending = pending.slice(end + 1)
    const kind = frame.type === 'control_request' ? frame.request.subtype : frame.type
    if (frame.type === 'control_request') {
      emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id,
        response: kind === 'get_settings'
          ? { model: 'claude-sonnet-5', permissionMode: 'default' }
          : { commands: [], models: [], capabilities: ['msg_lifecycle_v1'] } } })
    }
    if (kind === 'initialize') {
      emit({ type: 'system', subtype: 'init', session_id: session, uuid: 'init-1', model: 'claude-sonnet-5' })
    } else if (kind === 'interrupt') {
      withdraw()
      setTimeout(() => endTurn('error_during_execution'), ${STOP_GAP_MS})
    } else if (kind === 'control_response') {
      work()
    } else if (kind === 'user') {
      emit({ ...frame, session_id: session })
      const turnSeen = setInterval(() => {
        if (!existsSync(ASK)) return
        clearInterval(turnSeen)
        ask()
      }, 5)
    }
  }
})
process.stdin.on('end', () => process.exit(0))
`
}

/** A Slack thread whose message made Claude ask, with its card shown. */
async function askedFromSlack(plan: ClaudePlan) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-stopped-question-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const goPath = join(directory, 'go')
  const askPath = join(directory, 'ask')
  const scriptPath = join(directory, 'claude.cjs')
  await writeFile(scriptPath, scriptedClaude(plan, goPath, askPath))
  const server = new AgentHookServer()
  const panes = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  const detach = panes.attach(server)
  const chat = await ensureTestStructuredAgentSessionHost({
    stateDirectory: directory,
    hostId: 'local',
    teammateHomeBots: () => [],
    claimKeyId: 'key-1',
    logger: { warn: vi.fn(), error: vi.fn() },
    resolveWorkspacePath: async () => directory,
    resolveClaudeCommand: () => ({ command: process.execPath, prefixArgs: [scriptPath] }),
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' }),
    statusSink: {
      publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
      forget: (subject) => server.dropStructuredStatus(subject),
      publishChildWork: (...args) => server.ingestStructuredChildWork(...args),
      readChildWork: (subject) => server.getStructuredChildWorkViews(subject)
    }
  })
  cleanup.push(async () => {
    await stopStructuredAgentSessionRuntime()
    detach()
  })
  const attach = hostTestAttachParams(null, {
    provider: 'claude',
    agent: 'claude',
    providerHandle: undefined,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(directory, 'claude-home') }
  })
  // The host dates an operation by its id, so the fixture's fixed one reads as long expired.
  attach.envelope.clientOperationId = createStructuredAgentSessionOperationId(randomUUID)
  const attached = await chat.attach({ callerKey: 'client-1' }, attach)
  expect(attached).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(chat.readStatusSummary(CHAT)?.hostExecutionPhase).toBe('ready'))
  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId: CHAT,
    agent: 'claude',
    paneKey: PANE,
    bot: { kind: 'bot', botId: 'bot-1' },
    createdAt: 0
  }
  const workspaceId = HOST_TEST_LOCATION.workspaceId
  const workspace = { externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === workspaceId ? workspace : undefined),
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [workspaceId]: workspace })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
  const conversationChat = chat as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: {
      current: () => conversationChat,
      ensure: async () => conversationChat,
      onChanged: () => () => {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a linked bot chat reads only whether its bot may run.
    bots: {
      refusal: () => null,
      workLinks: async () => []
    } as unknown as ExternalConversationHost['bots']
  }
  const db = new OrchestrationDb(':memory:')
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => panes.latestRow(paneKey),
    onAgentPaneChange: (listener) => panes.subscribe(listener)
  })
  const events: ConversationEvent[] = []
  seam.watch(host, (event) => void (event.kind !== 'snapshot' && events.push(event)))
  cleanup.push(async () => {
    seam.dispose('connectors_disabled')
    db.close()
  })
  const deliver = (raw: object) =>
    dispatchDelivery(
      seam,
      host,
      { runTrigger: async () => false },
      { conversation: THREAD, expiresAt: 60_000, ...raw },
      () => 60_000
    )!.done
  expect(await deliver({ kind: 'send', deliveryId: 'ask', text: 'Pick a tree' })).toMatchObject({
    outcome: 'accepted'
  })
  // A card recorded before its turn belongs to none, and its dismissal then stops no turn.
  await vi.waitFor(
    async () => expect((await conversationChat.currentWork(CHAT))?.activeTurn()).toBeTruthy(),
    WAIT
  )
  await writeFile(askPath, '')
  await vi.waitFor(() => expect(told(events)).toContain('asked'), WAIT)
  return {
    chat: conversationChat,
    link,
    row: () => panes.latestRow(PANE),
    go: () => writeFile(goPath, ''),
    deliver,
    events
  }
}

/** What the conversation was told of its question, in order. */
const told = (events: readonly ConversationEvent[]): string[] =>
  events.flatMap((event) =>
    event.kind !== 'prompt'
      ? []
      : [event.answered ? `answered: ${event.answeredWith ?? '-'}` : 'asked']
  )

const isAsk = (event: ConversationEvent) => event.kind === 'prompt' && !event.answered

type Asked = Awaited<ReturnType<typeof askedFromSlack>>

const pendingCard = async ({ chat }: Asked) =>
  (await chat.currentWork(CHAT))!.actionablePrompts()[0]!

async function dismissInOrca(asked: Asked): Promise<void> {
  const { itemId, revision } = await pendingCard(asked)
  const fields = { prompt: { itemId, expectedRevision: revision } }
  const mutation = envelope(asked.chat, asked.link, 'agentSession.cancel', fields)!
  expect(
    await asked.chat.cancel(callerFor(asked.link), { ...fields, envelope: mutation })
  ).toMatchObject({ ok: true })
}

async function answerInOrca(asked: Asked, answer: { optionIds: string[]; other?: string }) {
  const { itemId, revision, body } = await pendingCard(asked)
  const [question] = body.kind === 'question' ? agentSessionPromptQuestions(body) : []
  const fields = {
    itemId,
    expectedRevision: revision,
    answers: [{ questionId: question!.id, ...answer }]
  }
  const mutation = envelope(asked.chat, asked.link, 'agentSession.respondTo:question', fields)!
  expect(
    await asked.chat.respondToPrompt(callerFor(asked.link), {
      ...fields,
      kind: 'question',
      envelope: mutation
    })
  ).toMatchObject({ ok: true })
}

const stopFromSlack = async ({ deliver }: Asked) =>
  expect(await deliver({ kind: 'cancel', deliveryId: 'stop' })).toEqual({ outcome: 'accepted' })

it.each([
  ['Stop from Slack', {}, stopFromSlack],
  ['dismissed in Orca', {}, dismissInOrca],
  ['Claude died', { onGo: 'die' }, ({ go }: Asked) => go()]
] as const)('%s: never told as answered, then or by the next message', async (_, plan, end) => {
  const asked = await askedFromSlack(plan)
  await end(asked)
  await vi.waitFor(() => expect(asked.row()?.state).toBe('done'), WAIT)
  expect(
    await asked.deliver({ kind: 'send', deliveryId: 'next', text: 'Pick another' })
  ).toMatchObject({ outcome: 'accepted' })
  // The next question is told only once the first one's outcome is.
  await vi.waitFor(() => expect(asked.events.filter(isAsk)).toHaveLength(2), WAIT)
  expect(told(asked.events)).toEqual(['asked', 'asked'])
})

it.each([
  ['picked', { optionIds: ['q1:choice-1'] }, 'answered: Birch'],
  ['typed', { optionIds: [], other: 'Larch' }, 'answered: -']
])('an answer %s in Orca is told', async (_, answer, answered) => {
  const asked = await askedFromSlack({})
  await answerInOrca(asked, answer)
  await vi.waitFor(() => expect(told(asked.events)).toEqual(['asked', answered]), WAIT)
})

it('a question Claude withdraws while its turn works on still closes', async () => {
  const asked = await askedFromSlack({ onGo: 'withdraw' })
  await asked.go()
  await vi.waitFor(() => expect(told(asked.events)).toEqual(['asked', 'answered: -']), WAIT)
})
