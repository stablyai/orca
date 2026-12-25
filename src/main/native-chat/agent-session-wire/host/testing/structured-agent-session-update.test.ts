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

it('keeps idle agents attached and cancels a fenced stop when the provider wakes', async () => {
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
    const admission = new TerminalUpdateAdmission()
    const census = await admission.closeAndCount(
      { durationMs: 60_000, fenceId: 'update' },
      async (stillFenced, recheck) => {
        const assessment = await host.assessUpdateChats(stillFenced)
        const check = assessment.recheckBeforeStop
        if (check) {
          recheck(() => check(false))
        }
        return assessment.blockedIds
      }
    )
    expect(census).toMatchObject({ settled: true, value: [] })
    expect(host.chatSessionCount()).toBe(1)
    expect(admission.ownsFence('update', census.closedUntil)).toBe(true)
    rig
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'wakeup', ordinal: 1 },
        { kind: 'turn', turnId: 'wakeup', startedAt: HOST_TEST_NOW, state: 'running' },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await host.flushStreamedEvents(SESSION)
    expect(admission.ownsFence('update', census.closedUntil)).toBe(false)
    expect(host.chatSessionCount()).toBe(1)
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

it('preserves a restart through a refused send and streamed text until an approval arrives', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true, recoveryCapsule: true })
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  try {
    await startContinuableTurn(rig)
    const deadline = admission.close(60_000, 'update')
    const { recheckBeforeStop } = await rig.host.assessUpdateChats(
      () => admission.ownsFence('update', deadline),
      true
    )
    expect(recheckBeforeStop?.(false)).toBe(false)
    const send = rig.send('One more thing', 'queue-if-active')
    expect(await send.result).toMatchObject({
      ok: false,
      refusal: { code: 'execution_owner_reconciling' }
    })
    expect(recheckBeforeStop?.(true)).toBe(true)
    const turn = { provider: 'codex', threadId: THREAD, turnId: 'turn-working' } as const
    const scope = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    rig
      .providerEvents()
      .appendItem(
        { ...turn, ordinal: 2 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Progress' }] },
        scope
      )
    expect(recheckBeforeStop?.(true)).toBe(true)
    await rig.host.flushStreamedEvents(SESSION)
    expect(recheckBeforeStop?.(true)).toBe(true)
    rig.providerEvents().appendItem({ ...turn, ordinal: 3 }, pendingApproval().body, scope)
    expect(recheckBeforeStop?.(true)).toBe(false)
    await rig.host.flushStreamedEvents(SESSION)
    expect(recheckBeforeStop?.(true)).toBe(false)
  } finally {
    admission.close(0, 'update')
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
    const ready = await rig.host.assessUpdateChats(fenced, true)
    expect(ready.recheckBeforeStop?.(true)).toBe(true)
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
