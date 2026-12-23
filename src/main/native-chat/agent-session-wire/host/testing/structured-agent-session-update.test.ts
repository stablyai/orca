import { expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { continueStructuredAgentSessionsAtLaunch } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { registerPooledProviderRelayChat } from '../../../../provider-relay/provider-relay-pooled-chats'
import type { AgentSessionIdleConfirmation } from '../../providers/structured-agent-session-adapter'
import { pendingApproval } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER
} from './structured-agent-session-rest-test-rig.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

it('releases only confirmed idle agents and preserves a send arriving during the update check', async () => {
  let confirm = async (): Promise<AgentSessionIdleConfirmation> => 'idle'
  const rig = await createQueuedMessageTestRig({
    wrapAdapter: (adapter) => ({ ...adapter, confirmIdle: () => confirm() })
  })
  try {
    const { host } = rig
    await host.flushStreamedEvents(SESSION)
    await host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
    await eventually(async () =>
      expect(await host.assessUpdateChats()).toEqual({ blockedIds: [], needsRelay: false })
    )
    expect(host.chatSessionCount()).toBe(1)
    let fenced = true
    confirm = async () => {
      fenced = false
      return 'idle'
    }
    expect(await host.assessUpdateChats(() => fenced)).toEqual({
      blockedIds: [SESSION],
      needsRelay: false
    })
    confirm = async () => 'unknown'
    expect(await host.assessUpdateChats(() => true)).toEqual({
      blockedIds: [SESSION],
      needsRelay: false
    })

    let message = ''
    confirm = async () => {
      message = await rig.workingSend()
      return 'idle'
    }
    expect(await host.assessUpdateChats(() => true)).toEqual({
      blockedIds: [SESSION],
      needsRelay: false
    })
    expect(host.chatSessionCount()).toBe(1)

    confirm = async () => 'idle'
    await rig.settleRejected(message, 'declined')
    await eventually(async () =>
      expect(await host.assessUpdateChats()).toEqual({ blockedIds: [], needsRelay: false })
    )
    expect(await host.assessUpdateChats(() => true)).toEqual({ blockedIds: [], needsRelay: false })
    expect(host.chatSessionCount()).toBe(0)
  } finally {
    await rig.dispose()
  }
})

it('accepts a busy agent only while quit can hand it back to its relay', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.workingSend()
    const unregister = registerPooledProviderRelayChat(SESSION, {
      reattached: () => false,
      keepable: () => true,
      detachForQuit: async () => true
    })
    try {
      expect(await rig.host.assessUpdateChats(() => true)).toEqual({
        blockedIds: [],
        needsRelay: true
      })
      expect(rig.host.chatSessionCount()).toBe(1)
    } finally {
      unregister()
    }
    expect(await rig.host.assessUpdateChats(() => true)).toEqual({
      blockedIds: [SESSION],
      needsRelay: false
    })
  } finally {
    await rig.dispose()
  }
})

async function startContinuableTurn(rig: QueuedMessageTestRig) {
  const send = await rig.workingSend()
  await rig.settleAccepted(send, 'working')
  await rig.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-working', ordinal: 1 },
    {
      kind: 'turn',
      turnId: 'turn-working',
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(send),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
  await eventually(async () =>
    expect(await rig.host.assessUpdateChats(undefined, true)).toEqual({
      blockedIds: [],
      needsRelay: false
    })
  )
}

it('preserves a queued follow-up when the waiting count must be read from disk', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true, recoveryCapsule: true })
  try {
    await startContinuableTurn(rig)
    const result = await rig.send('Check the output', 'queue-if-active').result
    expect(result).toMatchObject({ ok: true, value: { queued: {} } })
    rig.journal().queuedMessages.invalidateWaitingCount()
    expect((await rig.host.assessUpdateChats(() => true, true)).blockedIds).toEqual([SESSION])
    expect(await rig.drafts()).toMatchObject([{ state: 'waiting' }])
  } finally {
    await rig.dispose()
  }
})

it('blocks a direct turn asking for approval while restart eligibility is checked', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true, recoveryCapsule: true })
  try {
    await startContinuableTurn(rig)
    const capsule = rig.host.collaboratorsForTests().deps.recoveryCapsule!
    const check = capsule.canRecordForAutomaticContinuation.bind(capsule)
    vi.spyOn(capsule, 'canRecordForAutomaticContinuation').mockImplementationOnce(
      async (...args) => {
        const eligible = await check(...args)
        await rig
          .journal()
          .appendItem(
            { provider: 'codex', threadId: THREAD, turnId: 'turn-working', ordinal: 2 },
            pendingApproval().body,
            { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
        return eligible
      }
    )
    expect((await rig.host.assessUpdateChats(() => true, true)).blockedIds).toEqual([SESSION])
    expect(rig.host.chatSessionCount()).toBe(1)
  } finally {
    await rig.dispose()
  }
})

it('admits a direct running turn only for an opted-in update and continues it on the next host', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true, recoveryCapsule: true })
  try {
    await startContinuableTurn(rig)
    const fenced = () => true
    expect((await rig.host.assessUpdateChats(fenced)).blockedIds).toEqual([SESSION])
    rig
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'turn-working', ordinal: 2 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Still working' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    expect(await rig.host.assessUpdateChats(fenced, true)).toEqual({
      blockedIds: [],
      needsRelay: false
    })
    expect(rig.host.chatSessionCount()).toBe(1)
    await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
    rig.crashRestartHostProcess()
    expect(await rig.host.restartResume.list()).toMatchObject([
      { sessionId: SESSION, work: { kind: 'turn', id: 'turn-working' }, trigger: 'quit' }
    ])
    rig.dispatch.mockResolvedValue({
      state: 'accepted',
      providerIdentity: { provider: 'codex', threadId: THREAD, turnId: 'continued', ordinal: 0 }
    })
    const result = await continueStructuredAgentSessionsAtLaunch({
      store: rig.store,
      restartResume: rig.host.restartResume,
      startedAt: HOST_TEST_NOW,
      previousRunStartedAt: async () => HOST_TEST_NOW - 1,
      resumeWorkOnRestart: () => true
    })
    expect([...result.continued]).toEqual([SESSION])
    expect(await rig.host.restartResume.list()).toEqual([])
  } finally {
    await rig.dispose()
  }
})

it('refuses a new owner before reserving a lease and admits the same request after the update fence opens', async () => {
  const rig = await createRestTestRig()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  const release = admission.acquireCloseLease()
  try {
    const params = hostTestAttachParams(null)
    expect(await rig.host.attach(REST_TEST_CALLER, params)).toMatchObject({
      ok: false,
      refusal: { code: 'execution_owner_reconciling' }
    })
    expect(rig.store.getRecord(SESSION)).toBeFalsy()
    release()
    expect(await rig.host.attach(REST_TEST_CALLER, params)).toMatchObject({ ok: true })
  } finally {
    release()
    await rig.dispose()
  }
})
