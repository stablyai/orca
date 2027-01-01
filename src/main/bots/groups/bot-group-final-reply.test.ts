import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { botGroupContext } from '#shared/bots/groups/bot-group'
import type { GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../../host/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { groupTurnSnapshot as snapshot } from '../chats/bot-journal-submission.test-fixture'
import { webhookCallQuote } from '../../webhooks/webhook-call-file'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { webhookActorId, webhookRuleId } from '#shared/connector-webhook-contract'
import { ConnectorDelivery } from '#shared/connectors/connector-cloud-contract'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { AutomationService } from '../../automations/automation-service'
import {
  agentIdentityDispatcher,
  storeWith
} from '../../automations/automation-launch.test-fixture'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { WebhookCallRuns } from '../../webhooks/webhook-call-runs'
import { WebhookHostLedger } from '../../webhooks/webhook-host-ledger'
import { webhookCloudCalls } from '../../webhooks/webhook-cloud-routes'
import { botGroupTurnBody } from './bot-group-turn-body'
import { makeTestBot } from '../core/bot.test-fixture'
import { handOffGroupMentions } from './bot-group-mention-handoffs'

const journal = vi.hoisted(() =>
  vi.fn(async (): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    send: async () => ({ ok: true, value: { clientMessageId: 'sent', queued: {} } }),
    deps: { store: { requireWritableRecord: () => ({ lease: { runtimeFence: 1 } }) } },
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-final-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          assertEnabled: () => {},
          enabled: () => true,
          list: () => [
            { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
            { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' },
            { id: 'bot-2', name: 'Eve', avatar: null, agent: 'claude' }
          ]
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement and history only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-1'
  store.put({
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' },
      { botId: 'bot-2', sessionId: 'bot-group-member-eve' }
    ],
    replyMode: { kind: 'all' }
  })
  const append = (id: string) =>
    store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [{ ...TURN, operationId: id }]
    })
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  return { groups, store, groupId, append, restart }
}

it('routes two webhooks in one all-reply room only to their own seats until a member asks a peer', async () => {
  const { groups, store, groupId, restart } = room()
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-room-hooks-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })
  const members = store.get(groupId).members
  const bots = members
    .slice(0, 2)
    .map(({ botId }) => makeTestBot({ id: botId, folderWorkspaceId: 'f1' }))
  const hook = (index: number) => `wh_${String(index).repeat(16)}`
  const binding = (index: number) => ({
    ...EVENT_ONLY_SCHEDULE,
    bot: {
      botId: bots[index]!.id,
      runsIn: 'chat' as const,
      chat: { sessionId: members[index]!.sessionId, homeIfGone: true as const },
      resultsTo: 'chat' as const
    },
    on: [
      { source: 'webhook' as const, event: 'call' as const, id: webhookRuleId(hook(index)), rev: 1 }
    ]
  })
  // Event admission compares occurredAt with the automation's creation time.
  const now = 1_800_000_000_000
  vi.useFakeTimers({ now, toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { store: saved, automation } = await storeWith(binding(0))
  vi.mocked(saved.getBots).mockReturnValue(bots)
  const other = saved.createAutomation({
    name: 'Second',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    ...binding(1)
  })
  const entries = [automation, other]
  const envelope = {
    receivedAt: now,
    contentType: 'application/json',
    headers: {},
    body: {
      kind: 'json' as const,
      value: { botId: 'bot-2', groupId: 'elsewhere', text: '@Eve @Bob' }
    },
    truncated: false
  }
  const payload = webhookCallQuote({}, envelope)
  const outside = async (): Promise<never> => {
    throw new Error('Unexpected delivery outside the group')
  }
  const { dispatcher } = agentIdentityDispatcher(
    {
      ensure: outside,
      reset: outside,
      adoptContinuedHome: outside,
      withChat: outside,
      sendToChat: outside,
      sendToSession: outside,
      sendCardAnswer: outside
    },
    groups
  )
  const service = new AutomationService(saved, { botDispatcher: dispatcher })
  onTestFinished(() => service.stop())
  const automations = () => saved.listAutomations()
  const open = () => {
    const ledger = new WebhookHostLedger(
      testState.dir,
      () => 'owner',
      () => new Set()
    )
    const runs = new WebhookCallRuns({
      now: () => now,
      ledger,
      automations,
      runs: (id) => saved.listAutomationRuns(id),
      botFolder: () => null,
      cloud: {
        ...webhookCloudCalls(() => null),
        envelope: async () => ({ ok: true, value: envelope }),
        start: async () => ({ ok: true, value: { started: true } })
      },
      runForEvent: (id, event, gate) => service.runForEvent(id, event, gate)
    })
    return {
      ledger,
      receive: (index: number, callId: string, botId = bots[index]!.id) => {
        const rule = entries[index]!.on![0]!
        const delivery = ConnectorDelivery.parse({
          kind: 'trigger',
          deliveryId: callId,
          expiresAt: now + 60000,
          conversation: { source: 'webhook', externalId: callId },
          automationId: entries[index]!.id,
          triggerId: rule.id,
          botId,
          event: {
            key: callId,
            occurredAt: now,
            actorId: webhookActorId(hook(index)),
            webhook: { callId, epoch: 1 }
          }
        })
        if (delivery.kind !== 'trigger') {
          throw new Error('Expected trigger')
        }
        return runTriggerDelivery(
          {
            automations: automations(),
            bots,
            webhook: (input, event) => runs.receive(input, event),
            run: outside
          },
          delivery
        )
      }
    }
  }
  const host = open()
  const call = (index: number) => `call_${String(index).repeat(20)}`
  expect(await host.receive(0, call(0), bots[1]!.id)).toBe(false)
  for (const index of [0, 1]) {
    operationSent.mockResolvedValueOnce(false)
    expect(await host.receive(index, call(index))).toBe(true)
    expect(await host.receive(index, call(index))).toBe(true)
    await vi.waitFor(() => expect(store.messages(groupId)).toHaveLength(index + 1), {
      timeout: 5000
    })
  }
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  const resumed = open()
  expect(resumed.ledger.call(call(0))?.runId).toBe(saved.listAutomationRuns(automation.id)[0]!.id)
  expect(await resumed.receive(0, call(0))).toBe(true)
  const rows = store.messages(groupId)
  expect(rows.map((row) => row.turns.map((turn) => turn.sessionId))).toEqual([
    [SESSION],
    ['bot-group-member-bob']
  ])
  const first = rows[0]!
  const reply = '@Eve please check'
  await handOffGroupMentions(
    groups,
    first,
    first.turns[0]!,
    { full: reply, text: reply },
    () => true
  )
  expect(store.messages(groupId).filter((row) => row.mentioned)).toMatchObject([
    { rootRequestId: first.id, turns: [{ botId: 'bot-2' }] }
  ])
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  store.put({ ...store.get(groupId), members: members.slice(1) })
  expect(await resumed.receive(0, call(2))).toBe(true)
  await vi.waitFor(
    () =>
      expect(
        saved.listAutomationRuns(automation.id).some((run) => run.status === 'dispatch_failed')
      ).toBe(true),
    { timeout: 5000 }
  )
  expect(saved.listAutomationRuns(automation.id)).toHaveLength(2)
  expect(saved.listAutomationRuns(other.id)).toHaveLength(1)
  const history = restart().store.messages(groupId)
  expect(JSON.parse(botGroupContext(history.slice(0, 2), new Map(), members[2]!))).toEqual([
    { author: { kind: 'webhook' }, text: payload },
    { author: { kind: 'webhook' }, text: payload }
  ])
  expect(history).toHaveLength(3)
  const original = history[0]!
  expect(isBotGroupPersonPost(original)).toBe(false)
  for (const message of [original, history[2]!]) {
    expect(
      botGroupTurnBody({
        message,
        original,
        botName: 'Scout',
        roomName: 'Release',
        peerNames: [],
        context: '[]'
      })
    ).toMatchObject({ carriedAskers: [null] })
  }
})

it('replays an ordinary reply below what came since and hands it off once on veto', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say('@Bob finish')) })
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'original', after: 1 }])
  expect(store.message('original')?.turns[0].reply).toBeUndefined()
  const later = store.append({
    id: 'later',
    groupId,
    author: { kind: 'owner' },
    text: 'Newer post',
    createdAt: 30,
    turns: []
  })
  store.setLatest(groupId, { authorName: null, text: later.text, at: 30 }, { post: later.sequence })
  clearHostQuitPending()
  await vi.waitFor(() => {
    expect(store.message('reply:original')?.turns[0].handedOff).toEqual(['bot-1'])
    expect(groups.deliveries.size).toBe(0)
  })
  expect(store.messages(groupId).filter((line) => line.mentioned)).toHaveLength(1)
  expect(store.listing()[0].latest?.text).toBe('@Bob finish')
})

it('hands off to a name in the link text but not to names in link targets', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  const reply = '[@Eve][@Bob] check [this build](@Bob).\n\n[@Bob]: https://example.org/release'
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say(reply)) })
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  expect(store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-2'
  ])
})

it('recovers a completed owner turn and both peer handoffs once after restart', async () => {
  const { groups, groupId, append, restart } = room()
  append('original')
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  const restored = restart()
  clearHostQuitPending()
  onTestFinished(() => {
    journal.mockReset()
  })
  journal.mockResolvedValue({
    snapshot: snapshot('original', 'success', say('@Bob @Eve finish'))
  })
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  expect(restored.store.listing()[0].latest?.text).toBe('@Bob @Eve finish')
  expect(restored.store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-1',
    'handoff:original:bot-2'
  ])
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('keeps a recovered mention replayable if ownership ends while the room queue is held', async () => {
  const { groups, store, groupId, append } = room()
  const root = append('original')
  store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Started' }] })
  store.append({
    id: 'mail:report',
    groupId,
    rootRequestId: root.id,
    rootSequence: root.sequence,
    author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
    text: 'Worker done',
    createdAt: 5,
    mailFollowUp: true,
    turns: [{ ...TURN, operationId: 'report', mailbox: true, placed: true }]
  })
  const end = { snapshot: snapshot('report', 'success', say('@Bob finish')) }
  journal.mockResolvedValue(end)
  onTestFinished(() => {
    journal.mockReset()
  })
  const lock = Promise.withResolvers<void>()
  groups.queues.set(groupId, lock.promise)
  let current = true
  const recovery = resumeBotGroupReplies(groups, () => current)
  await vi.waitFor(() => expect(groups.queues.get(groupId)).not.toBe(lock.promise))
  current = false
  lock.resolve()
  await recovery
  expect(store.message('mail:report')?.turns[0].handedOff).toBeUndefined()
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'report' }])
  await resumeBotGroupReplies(groups, () => true)
  expect(store.message('mail:report')?.turns[0].handedOff).toEqual(['bot-1'])
  expect(store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})
