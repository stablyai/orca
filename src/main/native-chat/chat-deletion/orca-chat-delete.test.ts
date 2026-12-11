import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger } from '../../../shared/automation-event-triggers'
import { webhookRuleId } from '../../../shared/connector-webhook-contract'
import type { Bot } from '../../../shared/bot-types'
import type { AutomationBotTarget } from '../../../shared/automations/automation-definition'
import { Store } from '../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { RuntimeAutomationController } from '../../runtime/integrations/automations/runtime-automation-controller'
import { botChatTakingMail } from '../../runtime/rpc/methods/bots-chat-reach'
import { foldAgentSessionStatusEvent } from '../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session/agent-session-wire'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { deleteOrcaChat } from './orca-chat-delete'

let rig: QueuedMessageTestRig | undefined
let orchestration: OrchestrationDb | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  orchestration?.close()
  orchestration = undefined
  await rig?.dispose()
})

const fold = (events: readonly AgentSessionStatusEvent[]) =>
  events.reduce(foldAgentSessionStatusEvent, new Map())

// A deleted chat stopped on its usage limit: the stop the bot rows and parent chats read goes too.
it('drops a deleted chat from status readers subscribed, offline at the delete, or later', async () => {
  rig = await createQueuedMessageTestRig({
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const seen: AgentSessionStatusEvent[] = []
  host.subscribeStatus({ id: 'client', emit: (event) => seen.push(event) })
  // A client not shown this agent's sessions is not told their ids either.
  const otherAgent: AgentSessionStatusEvent[] = []
  host.subscribeStatus({
    id: 'other-agent',
    emit: (event) => otherAgent.push(event),
    readsAgent: (agent) => agent !== 'codex'
  })
  await host.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: NOW + 60 * 60_000 })
  host.collaboratorsForTests().clientDelivery.publishStatus(SESSION)
  await eventually(() => expect(fold(seen).get(SESSION)?.usageLimitContinue).toBeDefined())
  // A phone that kept the row and went offline before the delete.
  const offline: AgentSessionStatusEvent[] = []
  host.subscribeStatus({ id: 'phone', emit: (event) => offline.push(event) })()
  const kept = fold(offline)
  expect(kept.has(SESSION)).toBe(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; its orchestration-db steps catch this throw.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    // Only the host's list holds the chat here.
    closeChatTabs: async () => ({ hostList: true }),
    getOrchestrationDb: () => {
      throw new Error('no orchestration db in this test')
    }
  } as unknown as OrcaRuntimeService

  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({ outcome: 'deleted' })

  expect(fold(seen).has(SESSION)).toBe(false)
  expect(otherAgent.some((event) => event.type === 'removed')).toBe(false)
  const later: AgentSessionStatusEvent[] = []
  host.subscribeStatus({ id: 'later', emit: (event) => later.push(event) })
  expect(fold(later).has(SESSION)).toBe(false)
  const laterOtherAgent: AgentSessionStatusEvent[] = []
  host.subscribeStatus({
    id: 'later-other-agent',
    emit: (event) => laterOtherAgent.push(event),
    readsAgent: (agent) => agent !== 'codex'
  })
  expect(laterOtherAgent.some((event) => event.type === 'removed')).toBe(false)
  const reconnected: AgentSessionStatusEvent[] = []
  host.subscribeStatus({ id: 'phone', emit: (event) => reconnected.push(event) })
  expect(reconnected.reduce(foldAgentSessionStatusEvent, kept).has(SESSION)).toBe(false)
})

it('drops Orca queued follow-ups before stopping the provider when deleting a chat', async () => {
  const folderWorkspaceId = 'bot-folder'
  rig = await createQueuedMessageTestRig({
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(folderWorkspaceId),
      workspaceKind: 'folder'
    }
  })
  const { host, drafts, closeSession, dispatch, workingSend, send, store } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await workingSend()
  await send('follow-up that must never send after delete')
  await eventually(async () => expect(await drafts()).toHaveLength(1))

  const { journal } = await host.conversation(SESSION)
  let waitingAtClose: number | null = null
  const originalClose = closeSession.getMockImplementation()
  closeSession.mockImplementation(async (...args) => {
    waitingAtClose = journal.queuedMessages.waitingCount() ?? null
    return originalClose ? originalClose(...args) : true
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; its orchestration-db steps catch this throw.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    bots: {
      list: () => [{ id: 'bot-id', folderWorkspaceId, chatSessionId: null }],
      update: async () => {}
    },
    chatTabPeople: () => [],
    closeChatTabs: async () => ({ hostList: true }),
    getOrchestrationDb: () => {
      throw new Error('no orchestration db in this test')
    }
  } as unknown as OrcaRuntimeService

  expect(
    await deleteOrcaChat(runtime, SESSION, { botId: 'bot-id', sessionIds: [SESSION] })
  ).toEqual({
    outcome: 'refused',
    reason: 'unavailable'
  })
  expect(store.getRecord(SESSION)).toBeDefined()
  expect(await drafts()).toHaveLength(1)
  expect(closeSession).not.toHaveBeenCalled()

  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({ outcome: 'deleted' })
  expect(waitingAtClose).toBe(0)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each([
  'foreign bot',
  'changed lineage',
  'unread mail',
  'external link',
  'new link',
  'reopened'
] as const)(
  'keeps an unloaded closed bot chat with %s, but deletes the unchanged selection',
  async (veto) => {
    const folderWorkspaceId = 'bot-folder'
    rig = await createQueuedMessageTestRig({
      location: {
        ...HOST_TEST_LOCATION,
        workspaceId: folderWorkspaceKey(folderWorkspaceId),
        workspaceKind: 'folder'
      }
    })
    const { host, store } = rig
    setStructuredAgentSessionHost(host)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    await host.close(SESSION, 'evict')
    await host.setSessionTabVisibility(SESSION, false)
    expect(host.hasSession(SESSION)).toBe(false)

    const db = new OrchestrationDb(':memory:')
    orchestration = db
    const unread =
      veto === 'unread mail'
        ? db.admitBotRequest({
            rootKey: 'fixture-request',
            fromBotId: 'requester',
            toBotId: 'bot-id',
            purpose: 'question',
            depth: 1,
            record: '{}',
            message: {
              from: 'orca_session_id:session-sender',
              to: `orca_session_id:${SESSION}`,
              subject: 'Pending fixture question',
              type: 'question'
            }
          })
        : null
    if (unread) {
      expect(unread.kind).toBe('sent')
      expect(db.listUnreadBotRequests('bot-id')).toHaveLength(1)
    }
    let linked = veto === 'external link'
    const reachedGuard = Promise.withResolvers<void>()
    const releaseJournalLane = Promise.withResolvers<void>()
    const held = host.deps.journalDatabase.serialize(SESSION, () => releaseJournalLane.promise)
    const link: ExternalConversationLink = {
      source: 'discord',
      externalId: 'fixture-discord',
      sessionId: SESSION,
      agent: 'codex',
      paneKey: chatPaneKey(SESSION),
      createdAt: NOW
    }
    const linkStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [
        { id: folderWorkspaceId, externalConversations: linked ? [link] : [] }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only deletion's runtime reads are supplied; session, tab and journal writes use the real host.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      bots: {
        list: () => [{ id: 'bot-id', folderWorkspaceId, chatSessionId: null }],
        update: async () => {}
      },
      chatTabPeople: () => [],
      requireStore: () => linkStore,
      getOrchestrationDb: () => {
        reachedGuard.resolve()
        return db
      },
      listAutomationsForScope: () => ({ automations: [] })
    } as unknown as OrcaRuntimeService
    const selection = {
      botId: veto === 'foreign bot' ? 'other-bot' : 'bot-id',
      sessionIds: veto === 'changed lineage' ? [SESSION, 'session-missing'] : [SESSION]
    }

    const deletion = deleteOrcaChat(runtime, SESSION, selection)
    try {
      if (veto === 'reopened' || veto === 'new link') {
        await Promise.race([reachedGuard.promise, deletion])
        if (veto === 'reopened') {
          // A tab can reopen independently of the held conversation/journal lanes.
          await store.setSessionTabVisibility(SESSION, true)
        } else {
          linked = true
        }
      }
    } finally {
      releaseJournalLane.resolve()
      await held
    }
    expect(await deletion).toEqual({ outcome: 'refused', reason: 'unavailable' })
    expect(store.getRecord(SESSION)).not.toBeNull()
    expect(store.deletedChats.hasSession(SESSION)).toBe(false)

    if (unread?.kind === 'sent') {
      db.markAsRead([unread.message.id], { kind: 'orca' })
    }
    linked = false
    await store.setSessionTabVisibility(SESSION, false)
    expect(
      await deleteOrcaChat(runtime, SESSION, { botId: 'bot-id', sessionIds: [SESSION] })
    ).toEqual({ outcome: 'deleted' })
    expect(store.getRecord(SESSION)).toBeNull()
    expect(store.deletedChats.hasSession(SESSION)).toBe(true)
  }
)

it.each(['commit', 'fail'] as const)(
  'does not publish a dangling automation target when a strict chat delete writer may %s',
  async (outcome) => {
    const folderWorkspaceId = 'bot-folder'
    const location = {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(folderWorkspaceId),
      workspaceKind: 'folder' as const
    }
    rig = await createQueuedMessageTestRig({ location })
    const { host, store } = rig
    setStructuredAgentSessionHost(host)
    const dir = await mkdtemp(join(tmpdir(), 'orca-chat-automation-race-'))
    const authority = new ProfileStateSqliteAuthority(join(dir, 'profile.db'), 'fixture')
    const profile = new Store({
      dataFile: join(dir, 'state.json'),
      profileStateAuthority: authority
    })
    const db = new OrchestrationDb(':memory:')
    orchestration = db
    const bot = {
      id: 'bot-id',
      name: 'Fixture bot',
      hostId: 'local',
      folder: 'fixture-bot',
      folderWorkspaceId,
      agent: 'codex',
      avatar: null,
      paused: false,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      createdAt: NOW,
      updatedAt: NOW
    } satisfies Bot
    const unrelated = 'session-unrelated'
    const settledHooks = Promise.withResolvers<void>()
    const releaseHooks = Promise.withResolvers<void>()
    const releaseStaleHook = Promise.withResolvers<void>()
    const enteredWriter = Promise.withResolvers<void>()
    const releaseWriter = Promise.withResolvers<void>()
    let saves = 0
    let deletion: ReturnType<typeof deleteOrcaChat> | undefined
    let binding: Promise<PromiseSettledResult<unknown>[]> | undefined
    let staleBinding: Promise<PromiseSettledResult<unknown>[]> | undefined
    const runtimeReads = {
      ensureStructuredAgentSessionHost: async () => {},
      getOrchestrationDb: () => db,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }
    const controller = new RuntimeAutomationController(profile, {
      showRepo: async () => {
        throw new Error('unexpected project lookup')
      },
      showManagedWorktree: async () => {
        throw new Error('unexpected workspace lookup')
      }
    })
    const staleAutomationName = 'Stale fixture update'
    const rule: AutomationEventTrigger = { id: '', source: 'webhook', event: 'call', rev: 0 }
    controller.webhooks.set({
      advertised: () => true,
      signedOut: () => false,
      settle: async ({ next, current }) => {
        const save = ++saves
        const automationIdUsesStaleGate = current?.name === staleAutomationName
        if (save === 3) {
          settledHooks.resolve()
        }
        await (automationIdUsesStaleGate ? releaseStaleHook : releaseHooks).promise
        return {
          on: next.map((trigger) =>
            trigger.source === 'webhook'
              ? { ...trigger, id: webhookRuleId(`wh_${String(save).padStart(16, '0')}`), rev: 1 }
              : trigger
          )
        }
      },
      saved: () => {},
      abandoned: () => {}
    })
    const target = (sessionId: string): AutomationBotTarget => ({
      botId: bot.id,
      runsIn: 'chat',
      chat: { sessionId },
      resultsTo: 'none'
    })
    const input = {
      name: 'Fixture automation',
      prompt: 'Only a test fixture',
      agentId: 'codex',
      rrule: 'FREQ=DAILY',
      dtstart: NOW,
      timezone: 'UTC'
    } as const
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the synthetic runtime supplies only the read and housekeeping interfaces deleteOrcaChat uses.
    const runtime = {
      ...runtimeReads,
      bots: { list: () => [bot] },
      chatTabPeople: () => [],
      requireStore: () => profile,
      listAutomationsForScope: () => controller.listForScope()
    } as unknown as OrcaRuntimeService
    controller.botChat = (owned, id) => botChatTakingMail(runtime, owned, id)

    try {
      profile.saveBot(bot)
      await host.setSessionTabVisibility(SESSION, true)
      expect(
        await host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            location,
            providerHandle: { kind: 'codex', threadId: 'fixture-unrelated-thread' },
            envelope: {
              sessionId: unrelated,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            }
          })
        )
      ).toMatchObject({ ok: true })
      await host.setSessionTabVisibility(unrelated, true)
      const existing = await controller.create({ ...input, bot: target(unrelated) })
      const create = controller.create({ ...input, bot: target(SESSION), on: [rule] })
      const update = controller.update(existing.id, { bot: target(SESSION), on: [rule] })
      const stale = await controller.create({
        ...input,
        name: staleAutomationName,
        bot: target(unrelated)
      })
      staleBinding = Promise.allSettled([
        controller.update(stale.id, { bot: target(SESSION), on: [rule] })
      ])
      binding = Promise.allSettled([create, update])
      expect(await Promise.race([settledHooks.promise.then(() => 'waiting'), binding])).toBe(
        'waiting'
      )
      await host.close(SESSION, 'evict')
      await host.setSessionTabVisibility(SESSION, false)

      // Pause only the synthetic SQLite writer at the command boundary. All chat/store checks and
      // the successful write still use the real domain paths.
      const journal = host.deps.journalDatabase
      const effects = journal.effects.bind(journal)
      const spy = vi.spyOn(journal, 'effects').mockImplementation(async (entries) => {
        if (
          entries.some(
            (entry) =>
              entry.kind === 'store' &&
              entry.mutation.input.kind === 'command' &&
              entry.mutation.input.command.kind === 'forget-chat'
          )
        ) {
          enteredWriter.resolve()
          await releaseWriter.promise
          if (outcome === 'fail') {
            throw new Error('synthetic SQLite write failure')
          }
        }
        return effects(entries)
      })
      const selection = { botId: bot.id, sessionIds: [SESSION] }
      try {
        deletion = deleteOrcaChat(runtime, SESSION, selection)
        expect(await Promise.race([enteredWriter.promise.then(() => 'writing'), deletion])).toBe(
          'writing'
        )
        expect(
          (await controller.create({ ...input, bot: target(unrelated) })).bot?.chat?.sessionId
        ).toBe(unrelated)
        if (outcome === 'commit') {
          const rejectsRetarget = {
            status: 'rejected',
            reason: expect.objectContaining({ message: expect.stringContaining('takes mail') })
          }
          releaseHooks.resolve()
          expect(await binding).toEqual([rejectsRetarget, rejectsRetarget])
          expect(controller.show(existing.id).bot?.chat?.sessionId).toBe(unrelated)
          releaseWriter.resolve()
          expect(await deletion).toEqual({ outcome: 'deleted' })
          expect(store.deletedChats.hasSession(SESSION)).toBe(true)
          releaseStaleHook.resolve()
          expect(await staleBinding).toEqual([rejectsRetarget])
          expect(controller.show(stale.id).bot?.chat?.sessionId).toBe(unrelated)
        } else {
          releaseWriter.resolve()
          expect(await deletion).toMatchObject({ outcome: 'refused' })
          releaseHooks.resolve()
          releaseStaleHook.resolve()
          expect((await binding).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled'])
          expect((await staleBinding).map(({ status }) => status)).toEqual(['fulfilled'])
          expect(controller.show(existing.id).bot?.chat?.sessionId).toBe(SESSION)
          expect(store.getRecord(SESSION)).toBeDefined()
          spy.mockRestore()
          await expect(deleteOrcaChat(runtime, SESSION, selection)).resolves.toMatchObject({
            outcome: 'refused'
          })
          expect(store.deletedChats.hasSession(SESSION)).toBe(false)
        }
      } finally {
        spy.mockRestore()
      }
    } finally {
      releaseHooks.resolve()
      releaseWriter.resolve()
      releaseStaleHook.resolve()
      await Promise.allSettled([deletion, binding, staleBinding])
      await host.close(unrelated, 'evict')
      await profile.freezeWritesAsync()
      authority.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)
