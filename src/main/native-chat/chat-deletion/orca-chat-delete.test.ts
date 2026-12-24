import { afterEach, expect, it, vi } from 'vitest'
import { foldAgentSessionStatusEvent } from '../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session/agent-session-wire'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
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
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
})

const fold = (events: readonly AgentSessionStatusEvent[]) =>
  events.reduce(foldAgentSessionStatusEvent, new Map())

const deletingRuntime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; it finds no orchestration db.
  ({
    ensureStructuredAgentSessionHost: async () => {},
    reconcileStructuredQuestionAttention: () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    // Only the host's list holds the chat here.
    closeChatTabs: async () => ({ hostList: true }),
    getExistingOrchestrationDb: () => null
  }) as unknown as OrcaRuntimeService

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
  expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({ outcome: 'deleted' })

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

const recordTurn = (state: 'running' | 'completed') =>
  rig!.providerEvents().appendItem(
    { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 't1' },
    {
      kind: 'turn',
      turnId: 't1',
      state,
      ...(state === 'completed' ? { outcome: 'success' as const } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

async function chatWithQueuedFollowUp(): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig()
  const { host, drafts, workingSend, settleAccepted, send } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await settleAccepted(await workingSend(), 't1')
  recordTurn('running')
  await host.flushStreamedEvents(SESSION)
  await send('queued follow-up', 'queue-if-active').result
  await eventually(async () => expect(await drafts()).toHaveLength(1))
  return rig
}

it('deletes a chat without ever sending its queued follow-ups', async () => {
  const { host, store, dispatch } = await chatWithQueuedFollowUp()

  expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({ outcome: 'deleted' })

  expect(store.getRecord(SESSION)).toBeNull()
  expect(host.hasSession(SESSION)).toBe(false)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each(['the stop', 'the store'])(
  'keeps queued follow-ups paused when %s refuses the delete',
  async (refusedBy) => {
    const { host, store, drafts, queuePause, dispatch, closeSession } =
      await chatWithQueuedFollowUp()
    const queued = await drafts()
    if (refusedBy === 'the stop') {
      // The turn it waits behind ends as the stop fails, which would otherwise send it.
      closeSession.mockImplementationOnce(async () => {
        recordTurn('completed')
        await host.flushStreamedEvents(SESSION)
        return false
      })
    } else {
      vi.spyOn(store, 'forgetChat').mockResolvedValueOnce(false)
    }

    expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({
      outcome: 'refused',
      reason: 'unavailable'
    })

    expect(await drafts()).toEqual(queued)
    expect(await queuePause()).not.toBeNull()
    expect(dispatch).toHaveBeenCalledTimes(1)
  }
)
