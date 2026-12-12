import { afterEach, expect, it, vi } from 'vitest'
import { foldAgentSessionStatusEvent } from '../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session/agent-session-wire'
import { sharedCodexServerPool } from '../../codex/app-server/shared-servers/codex-shared-server-pool'
import { setProviderRelayRunPlacement } from '../../provider-relay/app-provider-relays'
import { forgetProviderRelayRunPlacement } from '../../provider-relay/provider-relay-run-placements'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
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
afterEach(async () => {
  vi.restoreAllMocks()
  forgetProviderRelayRunPlacement(SESSION)
  setStructuredAgentSessionHost(null)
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
  rig = await createQueuedMessageTestRig()
  const { host, drafts, closeSession, dispatch, workingSend, send } = rig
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
    bots: { list: () => [] },
    chatTabPeople: () => [],
    closeChatTabs: async () => ({ hostList: true }),
    getOrchestrationDb: () => {
      throw new Error('no orchestration db in this test')
    }
  } as unknown as OrcaRuntimeService

  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({ outcome: 'deleted' })
  expect(waitingAtClose).toBe(0)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('keeps the open chat tab intact when stopKeptChat refuses delete, and retires it once a retry succeeds', async () => {
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: 'daemon-1', pid: 7, startedAtMs: 1 },
    workload: 'w-kept-refused'
  })
  rig = await createQueuedMessageTestRig()
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await host.setSessionTabVisibility(SESSION, true)
  const originalTabId = host.getSessionTabId(SESSION)
  expect(originalTabId).not.toBeNull()

  const closeChatTabs = vi.fn(async () => ({ hostList: true }))
  const retireTab = vi.fn()
  const removeSavedTabs = vi.fn()
  const presentation = {
    raw: { worktreeId: 'wt-1', tabId: 'ui-tab-1' },
    saved: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; its orchestration-db steps catch this throw.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    closeChatTabs,
    captureStructuredAgentSessionPresentation: () => presentation,
    currentLocalStructuredSessionPresentation: () => presentation.raw,
    retireStructuredAgentSessionTabFromSnapshot: retireTab,
    removeCapturedStructuredSessionSavedTabs: removeSavedTabs,
    getOrchestrationDb: () => {
      throw new Error('no orchestration db in this test')
    }
  } as unknown as OrcaRuntimeService

  const stopKeptChat = vi
    .spyOn(sharedCodexServerPool(), 'stopKeptChat')
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)

  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({
    outcome: 'refused',
    reason: 'unavailable'
  })
  expect(stopKeptChat).toHaveBeenCalledTimes(1)
  expect(host.isSessionTabVisible(SESSION)).toBe(true)
  expect(host.getSessionTabId(SESSION)).toBe(originalTabId)
  expect(closeChatTabs).not.toHaveBeenCalled()
  expect(retireTab).not.toHaveBeenCalled()
  expect(removeSavedTabs).not.toHaveBeenCalled()
  expect(store.getRecord(SESSION)).not.toBeNull()

  // Retrying after the kept stop succeeds retires the surviving tab and forgets the chat.
  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({ outcome: 'deleted' })
  expect(stopKeptChat).toHaveBeenCalledTimes(2)
  expect(host.isSessionTabVisible(SESSION)).toBe(false)
  expect(closeChatTabs).toHaveBeenCalledTimes(1)
  expect(retireTab).toHaveBeenCalledWith(SESSION, 'ui-tab-1', 'wt-1')
  expect(removeSavedTabs).toHaveBeenCalledWith(SESSION, [])
  expect(store.getRecord(SESSION)).toBeNull()
})

it('retries stopChat rather than committing without tab retirement when a reopened session is closing', async () => {
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: 'daemon-1', pid: 7, startedAtMs: 1 },
    workload: 'w-reopen-closing'
  })
  rig = await createQueuedMessageTestRig()
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await host.setSessionTabVisibility(SESSION, true)

  const closeChatTabs = vi.fn(async () => ({ hostList: true }))
  const retireTab = vi.fn()
  const removeSavedTabs = vi.fn()
  const presentation = {
    raw: { worktreeId: 'wt-1', tabId: 'ui-tab-reopen' },
    saved: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; its orchestration-db steps catch this throw.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    closeChatTabs,
    captureStructuredAgentSessionPresentation: () => presentation,
    currentLocalStructuredSessionPresentation: () => presentation.raw,
    retireStructuredAgentSessionTabFromSnapshot: retireTab,
    removeCapturedStructuredSessionSavedTabs: removeSavedTabs,
    getOrchestrationDb: () => {
      throw new Error('no orchestration db in this test')
    }
  } as unknown as OrcaRuntimeService

  let pendingEvict: Promise<void> | undefined
  const stopKeptChat = vi
    .spyOn(sharedCodexServerPool(), 'stopKeptChat')
    .mockImplementationOnce(async () => {
      // Simulate a concurrent reopen whose close (e.g. idle/sleep eviction) is queued in the lane:
      // hasSession is still true when stopChat checks it, then false once the lane drains.
      await host.conversation(SESSION)
      pendingEvict = host.close(SESSION, 'evict')
      return true
    })
    .mockResolvedValueOnce(true)

  expect(await deleteOrcaChat(runtime, SESSION)).toEqual({ outcome: 'deleted' })
  await pendingEvict
  expect(stopKeptChat).toHaveBeenCalledTimes(2)
  expect(closeChatTabs).toHaveBeenCalledTimes(1)
  expect(retireTab).toHaveBeenCalledWith(SESSION, 'ui-tab-reopen', 'wt-1')
  expect(removeSavedTabs).toHaveBeenCalledWith(SESSION, [])
  expect(host.isSessionTabVisible(SESSION)).toBe(false)
  expect(store.getRecord(SESSION)).toBeNull()
})
