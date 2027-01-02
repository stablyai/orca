import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionIdleConfirmation } from '../../providers/structured-agent-session-adapter'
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
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

it('keeps the pending Codex suggestion across an update without replaying it on a normal quit', async () => {
  const rig = await createRestTestRig()
  try {
    expect(await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))).toMatchObject({
      ok: true
    })
    rig.host.publishPromptSuggestion(SESSION, { id: 'prediction', text: 'Run the tests' })
    for (const trigger of ['update', 'quit'] as const) {
      await rig.host.flushAllStreamedEvents({ trigger })
      const restarted = await rig.restart()
      await restarted.restorePromptSuggestionsAfterUpdate()
      const result = Promise.withResolvers<string | null>()
      const close = await restarted.subscribe({
        id: 'reader',
        sessionId: SESSION,
        showsPromptSuggestions: true,
        emit: (event) => {
          if (event.type === 'batch' && event.promptSuggestion !== undefined) {
            result.resolve(event.promptSuggestion?.text ?? null)
          }
        }
      })
      expect(await result.promise.finally(close)).toBe(
        trigger === 'update' ? 'Run the tests' : null
      )
    }
  } finally {
    await rig.dispose()
  }
})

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
