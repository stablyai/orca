import { afterEach, expect, it } from 'vitest'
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
  HOST_TEST_SESSION as SESSION
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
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
