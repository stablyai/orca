// Codex starts a goal's next turn within milliseconds, so a queued message that waited for an idle
// chat could miss turn after turn. It joins the goal's own turns; a person's turn still ends first.
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionOwnerProbe } from '../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { isStructuredAgentSessionGoalSetCommand } from '#shared/agent-session/view/structured-agent-session-composer'
import { structuredAgentSessionGoalObjective } from '#shared/agent-session/view/structured-agent-session-goal-mode'
import { ThreadGoalParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import {
  agentSessionAttachmentStoreRoot,
  parseAgentSessionAttachmentStorePath
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { readRecord } from '../../app-server/codex-item-field-readers'

const THREAD = 'thread-goal'
const SESSION = 'goal-chat'
const PERSON_TURN = 'turn-person'
const GOAL_TURN = 'turn-goal-1'
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

type SendOptions = { queue?: true; effort?: string; from?: AgentMessageSource }

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

function createFakeCodex() {
  let handlers: CodexAppServerConnectionHandlers = {}
  const steers: string[] = []
  const interrupts: unknown[] = []
  const emit = (method: string, params: Record<string, unknown>) =>
    handlers.onNotification?.(method, { threadId: THREAD, ...params })
  const item = (turnId: string, type: string, fields: Record<string, unknown> = {}) =>
    emit('item/started', { turnId, item: { id: randomUUID(), type, ...fields } })
  const echo = (turnId: string, params: Record<string, unknown>) =>
    item(turnId, 'userMessage', { clientId: params.clientUserMessageId, content: params.input })
  const start = (turnId: string) =>
    emit('turn/started', { turn: { id: turnId, status: 'inProgress' } })
  const connect = async (opened: CodexAppServerConnectionHandlers) => {
    handlers = opened
    await handlers.onSpawned?.(42_000)
    return {
      pid: 42_000,
      closed: false,
      request: async (method: string, params: unknown) => {
        const sent = readRecord(params)
        if (method === 'thread/start') {
          return { thread: { id: THREAD, turns: [] }, model: 'gpt-5-codex' }
        }
        if (method === 'turn/start') {
          start(PERSON_TURN)
          echo(PERSON_TURN, sent)
          return { turn: { id: PERSON_TURN, status: 'inProgress' } }
        }
        if (method === 'turn/steer') {
          const turnId = String(sent.expectedTurnId)
          steers.push(`${JSON.stringify(sent.input)} into ${turnId}`)
          queueMicrotask(() => echo(turnId, sent))
          return { turnId }
        }
        if (method === 'turn/interrupt') {
          interrupts.push(params)
        }
        if (method === 'thread/goal/set' && typeof sent.objective === 'string') {
          const goal = {
            threadId: THREAD,
            objective: sent.objective,
            status: 'active',
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: 1,
            updatedAt: 1
          }
          emit('thread/goal/updated', { turnId: null, goal })
          return { goal }
        }
        return method.endsWith('/list') ? { data: [] } : {}
      },
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => true
    }
  }
  return {
    connect,
    steers,
    interrupts,
    start,
    item,
    end: (turnId: string) =>
      emit('turn/completed', { turn: { id: turnId, status: 'completed', items: [] } }),
    setGoal: () =>
      emit('thread/goal/updated', {
        turnId: null,
        goal: { threadId: THREAD, objective: 'Finish the report', status: 'active', createdAt: 1 }
      })
  }
}

async function openGoalChat() {
  const codex = createFakeCodex()
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-goal-'))
  let now = 1_700_000_000_000
  const store = await openTestAgentSessionRecordStore(root)
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: root,
      codexHome: root,
      resumeThreadId: null
    }),
    openConnection: (_launch, handlers) => codex.connect(handlers ?? {}),
    readProcessStartTime: async () => now,
    sharedServers: () => false,
    onDispatchSettledLate: (settlement) => host.mutations.settleLateDispatch(settlement)
  })
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const host: StructuredAgentSessionHost = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }]),
    checkpointFolder: (_location, folder) => folder,
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter,
    journalDatabase,
    now: () => now,
    claimKeyId: 'goal-test-key',
    probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
      outcome: 'pid-absent'
    }))
  })
  cleanup = async () => {
    setAgentSessionAttachmentStore(null)
    await host.close(SESSION, 'user-close')
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  }
  const caller = { callerKey: 'desktop:goal', resolvedBy: 'desktop-renderer' as const }
  const operationId = () => createStructuredAgentSessionOperationId(randomUUID, ++now)
  const params = {
    envelope: {
      sessionId: SESSION,
      clientOperationId: operationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: `folder:${root}`,
      workspaceKind: 'folder' as const
    },
    provider: 'codex' as const,
    agent: 'codex' as const,
    accountHome: { variable: 'CODEX_HOME' as const, path: root },
    runtimeKind: 'native' as const
  }
  params.envelope.payloadFingerprint = computeAgentSessionPayloadFingerprint({
    method: 'agentSession.attach',
    sessionId: SESSION,
    fields: attachFingerprintFields(params)
  })
  expect(await host.attach(caller, params)).toMatchObject({ ok: true })
  const send = async (text: string, { queue, effort, from }: SendOptions = {}) => {
    const clientOperationId = operationId()
    const result = await host.send(caller, {
      ...structuredAgentSessionMessageSendMutation({
        sessionId: SESSION,
        clientOperationId,
        expectedRuntimeFence: store.getRecord(SESSION)!.lease.runtimeFence,
        body: { ...structuredAgentSessionSendBody(text, []), ...(from ? { from } : {}) },
        ...(queue ? { delivery: 'queue-if-active' } : {}),
        ...(effort ? { options: { effort } } : {})
      }),
      ...(from ? {} : { userSend: true })
    })
    expect(result).toMatchObject({ ok: true })
    return clientOperationId
  }
  const { reads, queuedMessages } = host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const submitGoal = (text: string) => {
    const change = { kind: 'set' as const, objective: structuredAgentSessionGoalObjective(text) }
    return host.mutations.changeThreadGoal(
      caller,
      ThreadGoalParams.parse({
        envelope: {
          sessionId: SESSION,
          clientOperationId: operationId(),
          expectedRuntimeFence: store.getRecord(SESSION)!.lease.runtimeFence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.threadGoal',
            sessionId: SESSION,
            fields: { change }
          })
        },
        change
      })
    )
  }
  /** Once Codex has taken the send in, only its running turn can hold the queue. */
  const accepted = (id: string) =>
    vi.waitFor(async () =>
      expect(await reads.submission(id)).toMatchObject({ dispatchState: 'accepted' })
    )
  /** Queues both; the second's admission runs behind the queue's look at the first. */
  const queueTwo = async (first: string, second: string) => {
    const id = await send(first, { queue: true })
    await send(second, { queue: true })
    return () => queuedMessages.get(id)
  }
  const setApprovalMode = (permissionMode: string) =>
    store.replaceSessionOptions({
      sessionId: SESSION,
      fence: store.getRecord(SESSION)!.lease.runtimeFence,
      permissionMode,
      now
    })
  return {
    codex,
    root,
    reads,
    submitGoal,
    attachmentClaims: (uploadId: string) =>
      journalDatabase.readers.database({ kind: 'attachment-sessions', uploadId }),
    send,
    accepted,
    queueTwo,
    queued: (id: string) => queuedMessages.get(id),
    setApprovalMode,
    settle: () => host.flushStreamedEvents(SESSION)
  }
}

const steer = (text: string, turnId: string) =>
  `${JSON.stringify([{ type: 'text', text }])} into ${turnId}`

it('keeps Unicode goals inline and saves an oversized multiline goal in a claimed file', async () => {
  const { root, reads, submitGoal, attachmentClaims, settle } = await openGoalChat()
  const inline = '\u{1f680}'.repeat(4_000)
  expect(await submitGoal(`/goal ${inline}`)).toMatchObject({ ok: true })
  await settle()
  expect((await reads.threadGoalSource()).goal?.objective === inline).toBe(true)

  const objective = `${'Keep all of this text.\n'.repeat(220)}Last line.`
  const command = `/goal ${objective}`
  expect(isStructuredAgentSessionGoalSetCommand(command)).toBe(true)
  // Failure to write the file must not replace the existing goal.
  expect(await submitGoal(command)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'journalWriteFailed' } }
  })
  expect((await reads.threadGoalSource()).goal?.objective === inline).toBe(true)

  const attachmentRoot = agentSessionAttachmentStoreRoot(root)
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(attachmentRoot, { hasSession: (id) => id === SESSION })
  )
  expect(await submitGoal(command)).toMatchObject({ ok: true })
  await settle()
  const reference = (await reads.threadGoalSource()).goal?.objective ?? ''
  const path = /^Read the attached goal before continuing\. @(?:"([^"]+)"|(\S+))$/.exec(reference)
  const saved = path?.[1] ?? path?.[2] ?? ''
  const stored = parseAgentSessionAttachmentStorePath(attachmentRoot, saved)
  expect(stored?.name).toBe('goal-objective.md')
  expect(await readFile(saved, 'utf8')).toBe(objective)
  expect(await attachmentClaims(stored!.uploadId)).toEqual({
    kind: 'attachment-sessions',
    sessionIds: [SESSION]
  })
})

it('hands queued messages in order to the turns a goal opens, never to the turn a person opened', async () => {
  const { codex, send, accepted, queueTwo, settle } = await openGoalChat()
  codex.setGoal()
  await accepted(await send('open the turn'))
  const first = await queueTwo('first', 'second')
  expect(await first()).toMatchObject({ state: 'waiting' })

  codex.end(PERSON_TURN)
  codex.start('turn-goal-1')
  await vi.waitFor(() =>
    expect(codex.steers).toEqual([steer('first', 'turn-goal-1'), steer('second', 'turn-goal-1')])
  )

  // A steer drops the answer Codex is writing, so messages wait for the step after it.
  codex.end('turn-goal-1')
  codex.start('turn-goal-2')
  codex.item('turn-goal-2', 'agentMessage', { text: '' })
  await settle()
  const third = await queueTwo('third', 'fourth')
  expect(await third()).toMatchObject({ state: 'waiting' })
  codex.item('turn-goal-2', 'reasoning')
  await vi.waitFor(() =>
    expect(codex.steers.slice(2)).toEqual([
      steer('third', 'turn-goal-2'),
      steer('fourth', 'turn-goal-2')
    ])
  )
})

/** A goal's own turn running after a person's turn set its effort. */
async function openGoalTurn() {
  const chat = await openGoalChat()
  chat.codex.setGoal()
  await chat.accepted(await chat.send('open the turn', { effort: 'low' }))
  chat.codex.end(PERSON_TURN)
  chat.codex.start(GOAL_TURN)
  await chat.settle()
  return chat
}

it.each<[string, SendOptions]>([
  ['a steer', { effort: 'low' }],
  ["another agent's mail", { queue: true, from: MAIL }]
])('lets %s past a queued message whose settings need a new turn', async (_name, options) => {
  const { codex, send, queued } = await openGoalTurn()
  const differs = await send('differs', { queue: true, effort: 'high' })
  await send('goes past', options)
  await vi.waitFor(() => expect(codex.steers).toEqual([steer('goes past', GOAL_TURN)]))
  expect(await queued(differs)).toMatchObject({ state: 'waiting' })
})

it('never cancels a goal turn for a message queued after an approval mode change', async () => {
  const { codex, queueTwo, setApprovalMode, settle } = await openGoalTurn()
  await setApprovalMode('full-access')
  const first = await queueTwo('first', 'second')
  await settle()
  expect(await first()).toMatchObject({ state: 'waiting' })
  expect(codex.interrupts).toEqual([])
  expect(codex.steers).toEqual([])
})
