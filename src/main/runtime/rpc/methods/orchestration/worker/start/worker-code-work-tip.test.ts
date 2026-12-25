// Privacy invariant: the tip answers only the bot's owner, in a direct chat. The chat host, its
// journal, the acting-for records and the turn read are real; only the bot list, its work record and
// a chat's link are the test's.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionMessagePayload } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { BotSchema, type Bot } from '../../../../../../../shared/bot-types'
import type { BotRequestAsker } from '../../../../../../../shared/bots/access/bot-acts-for'
import { makeTestBot } from '../../../../../../../shared/bots/bot.test-fixture'
import { applyBotUpdates } from '../../../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import { BotWorkStore } from '../../../../../../bots/bot-work-store'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import {
  getOrchestrationMutationExecutor,
  type DurableMutationInvocation
} from '../../../../orchestration/mutations/orchestration-mutation-executor'
import { withWorkerStartNext } from '../../receipt-next'
import { createOrchestrationRpcHarness, type OrchestrationRpcState } from '../../rpc-test-harness'
import { prepareCodeWorkTip } from './worker-code-work-tip'

const TIP =
  'Tell your owner once: another agent does this in the background, and they can ask you to make code changes yourself.'
const HOME = 'home-chat'
const PLACE = 'place-chat'
const OWNER: BotRequestAsker[] = [{ kind: 'owner' }]
const KIM: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct_kim',
  workspaceId: null,
  role: 'member'
}
const GUEST: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_GUEST',
  workspaceId: null,
  role: null,
  placeKind: 'direct_message'
}
const LOCATION = {
  ...HOST_TEST_LOCATION,
  workspaceId: folderWorkspaceKey(makeTestBot().folderWorkspaceId)
}

const h = createOrchestrationRpcHarness()
let state: OrchestrationRpcState
let rig: QueuedMessageTestRig
let bot: Bot
let work: BotWorkStore
let links: Record<string, unknown>

beforeEach(async () => {
  bot = makeTestBot({ id: 'bot-1', agent: 'codex', chatSessionId: HOME })
  work = BotWorkStore.open(':memory:')
  links = {}
  state = h.setup(false)
  const { runtime } = state
  rig = await createQueuedMessageTestRig({ sessionId: HOME, location: LOCATION })
  setStructuredAgentSessionHost(rig.host)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.bots, 'list').mockImplementation(() => [bot])
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.bots, 'update').mockImplementation(async (_id, edit) => {
    const updates = typeof edit === 'function' ? edit(bot) : edit
    // Through the schema, as a restart reads it back.
    bot = updates ? BotSchema.parse(applyBotUpdates(bot, updates)) : bot
    return bot
  })
  vi.spyOn(runtime.botWork, 'hasStarted').mockImplementation(async (id) => work.hasAny(id))
  vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the turn read and the tip read only these seam members.
    { linkForSession: (id: string) => links[id], replyTarget: () => null } as never
  )
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  work.dispose()
  h.cleanup()
  vi.restoreAllMocks()
})

async function openChat(sessionId: string): Promise<void> {
  const attached = await rig.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location: LOCATION,
      providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` }
    })
  )
  expect(attached).toMatchObject({ ok: true })
}

/** A message the chat takes, with what Orca writes on it. */
async function say(sessionId: string, marks: Partial<AgentJournalMessageItem>): Promise<string> {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'fix the login bug' }],
    ...marks
  }
  const fields = { body: agentSessionMessagePayload(body) }
  const clientOperationId = hostTestOperationId()
  const sent = await rig.host.send(QUEUED_RIG_CALLER, {
    envelope: {
      sessionId,
      clientOperationId,
      expectedRuntimeFence: 1,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId,
        fields
      })
    },
    body,
    ...(marks.typedBy ? { userSend: true as const } : {})
  })
  expect(sent).toMatchObject({ ok: true })
  await eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(
      rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === clientOperationId)
    ).toBe(true)
  })
  return clientOperationId
}

const TYPED = { typedBy: { by: 'host' } } as const

async function start(
  sessionId: string,
  receipt: Record<string, unknown> = { state: 'ready' }
): Promise<string> {
  const id = testOrcaSessionId(sessionId)
  const caller: OrchestrationSessionCaller = {
    sessionId: id,
    orcaSessionId: id,
    address: `orca_session_id:${id}`,
    terminalHandle: null,
    paneKey: null,
    workspaceId: LOCATION.workspaceId
  }
  const withTip = await prepareCodeWorkTip({ runtime: state.runtime, orchestrationCaller: caller })
  recordWork(`dispatch-${Math.random()}`)
  return JSON.stringify(await withTip(withWorkerStartNext(receipt)))
}

function recordWork(dispatchId: string) {
  work.makeCurrent({
    botId: bot.id,
    address: { source: 'chat', externalId: HOME },
    taskId: 'task',
    dispatchId,
    host: 'local'
  })
}

/** What the connector stamps on a message in a place of that kind. */
function askedIn(kind: string, role: 'owner' | null): Partial<AgentJournalMessageItem> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a newer cloud may send a kind this build has no name for.
  return {
    origin: 'connector',
    asker: { source: 'slack', userId: 'U_ASKER', role, place: { kind, id: 'C1' } }
  } as Partial<AgentJournalMessageItem>
}

function anotherAssistantsRequest(): Partial<AgentJournalMessageItem> {
  const admitted = state.db.admitBotRequest({
    rootKey: 'root',
    fromBotId: 'bot-2',
    toBotId: bot.id,
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify({ purpose: 'handoff', askers: OWNER }),
    message: { from: 'term_other', to: 'home', subject: 'Fix it', type: 'handoff' }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  const messages = [{ messageId: admitted.message.id, runId: 'run', from: 'bot-2' }]
  return {
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'home', dispatchId: null, messages }
    }
  }
}

const automationRun = (): Partial<AgentJournalMessageItem> => ({
  origin: 'automation-run',
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Digest',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null
    },
    trigger: 'manual',
    instructionsLength: 3
  }
})

type Place = {
  says: () => Partial<AgentJournalMessageItem>
  chat?: string
  actsFor?: BotRequestAsker[]
  link?: unknown
  shared?: true
}
const SHARE = {
  kind: 'account' as const,
  shareId: 'share-1',
  accountId: 'acct_kim',
  email: 'kim@example.com',
  addedAt: 1
}
const THREAD_LINK = {
  source: 'slack',
  externalId: 'T1:C1:1.1',
  bot: { kind: 'bot', botId: 'bot-1' }
}

async function startIn(place: Place): Promise<string> {
  const chat = place.chat ?? PLACE
  bot = { ...bot, ...(place.shared ? { shares: [SHARE] } : {}) }
  links[chat] = place.link
  if (place.actsFor) {
    state.db.recordBotConversationActsFor(chat, { actsFor: place.actsFor })
  }
  await openChat(chat)
  await say(chat, place.says())
  return start(chat)
}

it.each<[string, Place]>([
  ["the owner's own chat in Orca", { says: () => TYPED }],
  [
    "the owner's own chat with an assistant shared with a teammate",
    { says: () => TYPED, shared: true }
  ],
  [
    'a direct message with the owner',
    {
      says: () => askedIn('direct_message', 'owner'),
      link: { ...THREAD_LINK, externalId: 'T1:D1' }
    }
  ]
])('shows once in %s', async (_name, place) => {
  expect(await startIn(place)).toContain(TIP)
  expect(await start(PLACE)).not.toContain(TIP)
})

it.each<[string, Place]>([
  ['a public channel', { says: () => askedIn('public_channel', 'owner') }],
  ['a private channel', { says: () => askedIn('private_channel', 'owner') }],
  ['a group chat', { says: () => askedIn('group_message', 'owner') }],
  ['an unknown kind of place', { says: () => askedIn('huddle', 'owner') }],
  [
    "a channel thread's chat, typed in Orca",
    { says: () => TYPED, actsFor: OWNER, link: THREAD_LINK }
  ],
  ['a group room', { says: () => TYPED, chat: 'bot-group-member-1' }],
  ["a teammate's chat, typed by the owner", { says: () => TYPED, actsFor: [KIM] }],
  ["a guest's direct message", { says: () => askedIn('direct_message', null) }],
  ["a guest's chat, typed by the owner", { says: () => TYPED, actsFor: [GUEST] }],
  [
    "the owner's chat, sent by a local agent's command line",
    { says: () => ({ typedBy: { by: 'agent' } }), actsFor: OWNER }
  ],
  [
    "the owner's chat, typed by a teammate",
    {
      says: () => ({
        typedBy: { by: 'device', deviceId: 'd1', accountId: 'acct_kim', own: false }
      }),
      actsFor: OWNER,
      shared: true
    }
  ],
  ["another assistant's request", { says: anotherAssistantsRequest, actsFor: OWNER }],
  ['an automation run', { says: automationRun, actsFor: OWNER }]
])('waits in %s, then shows in a direct chat', async (_name, place) => {
  expect(await startIn(place)).not.toContain(TIP)
  expect(bot.codeWorkTip).toBe('due')
  await say(HOME, TYPED)
  expect(await start(HOME)).toContain(TIP)
})

it('waits in a turn agent mail opened, also after an earlier message of the owner', async () => {
  const mail: Partial<AgentJournalMessageItem> = {
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'home',
        dispatchId: null,
        messages: [{ messageId: 'msg_report', runId: 'run', from: 'term_worker' }]
      }
    }
  }
  state.db.recordBotConversationActsFor(HOME, { actsFor: OWNER })
  await rig.settleAccepted(await say(HOME, mail), 'mail-1')
  expect(await start(HOME)).not.toContain(TIP)
  await rig.settleAccepted(await say(HOME, TYPED), 'owner')
  await rig.settleAccepted(await say(HOME, mail), 'mail-2')
  expect(await start(HOME)).not.toContain(TIP)
  await say(HOME, TYPED)
  expect(await start(HOME)).toContain(TIP)
})

it('shows once when two starts run at the same time, after a failed one', async () => {
  await say(HOME, TYPED)
  expect(await start(HOME, { state: 'failed' })).not.toContain(TIP)
  const both = await Promise.all([start(HOME), start(HOME)])
  expect(both.filter((receipt) => receipt.includes(TIP))).toHaveLength(1)
})

it('never shows for a bot whose work record holds an earlier start, closed ones too', async () => {
  await say(HOME, TYPED)
  recordWork('earlier')
  work.close(work.liveRows(bot.id)[0]!, 'stopped', 1000)
  expect(await start(HOME)).not.toContain(TIP)
  expect(work.pruneClosed(1001, 0)).toBe(1)
  expect(await start(HOME)).not.toContain(TIP)
})

it('a retry with the same request ID repeats the saved answer and uses up nothing', async () => {
  await say(HOME, TYPED)
  const invoke = vi.fn(async (mutation?: DurableMutationInvocation) => {
    // As a worker start's acceptance opens it.
    state.db.beginMutationReceipt(mutation!.identity)
    return JSON.parse(await start(HOME))
  })
  const params = { task: 'task_1', agent: 'codex' }
  const request = {
    id: 'rpc-1',
    authToken: 'test',
    method: 'orchestration.workerStart',
    orchestrationRequestId: 'request-1',
    params
  }
  const executor = getOrchestrationMutationExecutor(state.runtime)
  const first = JSON.stringify(await executor.run(request, params, invoke))
  const retried = JSON.stringify(await executor.run(request, params, invoke))
  expect(first.split(TIP)).toHaveLength(2)
  expect(retried.split(TIP)).toHaveLength(2)
  expect(invoke).toHaveBeenCalledOnce()
})
