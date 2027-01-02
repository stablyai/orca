import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { PROVIDER_EXIT_ROW_PREFIX } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { withNativeChatCutTurnNotices } from '#shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { agentSubmissionNeverHandedOver } from '#shared/agent-session/requests/agent-did-not-start'
import { dispatchRejectedByTransientStartFailure } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { StructuredAgentSessionRequestFailure } from '../../observations/structured-agent-session-request-failures'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Unexpected provider exit during pre-dispatch handover must fail as providerExited (unwritten and
// retryable) with a visible exit row and request-failure notice, never silently as user Stop.
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

function pauseDispatchOnAbort(current: QueuedMessageTestRig): Promise<void> {
  let markEntered = (): void => {}
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  current.dispatch.mockImplementationOnce(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        markEntered()
        if (signal?.aborted) {
          reject(signal.reason)
          return
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
  )
  return entered
}

function pauseDispatchForFreshAdmission(current: QueuedMessageTestRig): Promise<void> {
  let markEntered = (): void => {}
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  current.dispatch.mockImplementationOnce(async ({ signal, admitFreshInput }) => {
    await new Promise<void>((resolve) => {
      markEntered()
      if (signal?.aborted) {
        resolve()
        return
      }
      signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    await admitFreshInput!(
      () => ({ kind: 'write' as const, send: () => Promise.resolve() }),
      signal
    )
    return { state: 'admitted' as const }
  })
  return entered
}

async function openReadyChild(current: QueuedMessageTestRig): Promise<{
  fence: number
  generation: string
}> {
  const first = await current.workingSend()
  await current.settleAccepted(first, 'warmup')
  await current.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-warmup', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'turn-warmup',
      state: 'completed',
      outcome: 'success',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW
    },
    { fence: 1, turnScope: { kind: 'thread' } }
  )
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)!.child!
  return { fence: child.fence, generation: child.generation! }
}

async function exitRows(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter((item) => {
    const key = parseAgentJournalItemKey(item.itemId)
    return (
      item.body.kind === 'status' &&
      item.body.tone === 'error' &&
      key?.provider === 'orca' &&
      key.clientMessageId.startsWith(PROVIDER_EXIT_ROW_PREFIX)
    )
  })
}

describe('pre-dispatch handover provider exit', () => {
  it('surfaces unexpected exit during pre-dispatch handover as unwritten providerExited', async () => {
    const failures: StructuredAgentSessionRequestFailure[] = []
    rig = await createQueuedMessageTestRig({
      onRequestFailure: (failure) => failures.push(failure)
    })
    const { fence, generation } = await openReadyChild(rig)

    const entered = pauseDispatchOnAbort(rig)
    const sent = rig.send('run my bot task')
    expect(await sent.result).toMatchObject({ ok: true })
    await entered

    await rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      fence,
      acquisitionGeneration: generation,
      cause: 'unexpected-exit',
      reason: 'hermes process exited unexpectedly'
    })

    await eventually(async () => {
      const sub = await rig!.submission(sent.id)
      expect(sub?.dispatchState).toBe('rejected')
    })

    const sub = (await rig.submission(sent.id))!
    expect(sub.rejection).toMatchObject({
      kind: 'providerExited',
      neverReachedAgent: true
    })
    expect(agentSubmissionNeverHandedOver(sub)).toBe(true)
    expect(dispatchRejectedByTransientStartFailure(sub)).toBe(true)

    expect(failures).toContainEqual(
      expect.objectContaining({
        sessionId: SESSION,
        id: agentJournalSubmissionKey(sent.id),
        kind: 'refused-send',
        outcome: 'failure'
      })
    )
    expect(await exitRows(rig)).toHaveLength(1)
  })

  it('preserves neverReachedAgent when unexpected exit aborts admitFreshInput', async () => {
    const failures: StructuredAgentSessionRequestFailure[] = []
    rig = await createQueuedMessageTestRig({
      onRequestFailure: (failure) => failures.push(failure)
    })
    const { fence, generation } = await openReadyChild(rig)

    const entered = pauseDispatchForFreshAdmission(rig)
    const sent = rig.send('run through fresh admission')
    expect(await sent.result).toMatchObject({ ok: true })
    await entered

    await rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      fence,
      acquisitionGeneration: generation,
      cause: 'unexpected-exit',
      reason: 'provider exited before fresh admission'
    })

    await eventually(async () => {
      const sub = await rig!.submission(sent.id)
      expect(sub?.dispatchState).toBe('rejected')
    })

    const sub = (await rig.submission(sent.id))!
    expect(sub.rejection).toMatchObject({
      kind: 'providerExited',
      neverReachedAgent: true
    })
    expect(agentSubmissionNeverHandedOver(sub)).toBe(true)
    expect(dispatchRejectedByTransientStartFailure(sub)).toBe(true)
    expect(failures).toContainEqual(
      expect.objectContaining({
        sessionId: SESSION,
        id: agentJournalSubmissionKey(sent.id),
        kind: 'refused-send',
        outcome: 'failure'
      })
    )
    expect(await exitRows(rig)).toHaveLength(1)
  })

  it('keeps user Stop during pre-dispatch handover cancelled', async () => {
    const failures: StructuredAgentSessionRequestFailure[] = []
    rig = await createQueuedMessageTestRig({
      onRequestFailure: (failure) => failures.push(failure)
    })
    await openReadyChild(rig)

    const entered = pauseDispatchOnAbort(rig)
    const sent = rig.send('stop me before dispatch')
    expect(await sent.result).toMatchObject({ ok: true })
    await entered

    expect(await rig.stop()).toMatchObject({ ok: true })

    await eventually(async () => {
      const sub = await rig!.submission(sent.id)
      expect(sub?.dispatchState).toBe('rejected')
    })

    const sub = (await rig.submission(sent.id))!
    expect(sub.rejection).toMatchObject({ kind: 'cancelled', neverReachedAgent: true })
    expect(agentSubmissionNeverHandedOver(sub)).toBe(false)
    expect(dispatchRejectedByTransientStartFailure(sub)).toBe(false)
    expect(failures).toEqual([])
    expect(await exitRows(rig)).toEqual([])
  })

  it('writes the toolFreeRunStopped status row for an already-accepted prompt when exit lands after interrupt', async () => {
    rig = await createQueuedMessageTestRig()
    const { fence, generation } = await openReadyChild(rig)

    const accepted = await rig.workingSend()
    await rig.settleAccepted(accepted, 'tidy-up')
    await rig.journal().appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-tidy-up', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'turn-tidy-up',
        state: 'interrupted',
        startedAt: HOST_TEST_NOW,
        completedAt: HOST_TEST_NOW
      },
      { fence, turnScope: { kind: 'thread' } }
    )

    await rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      fence,
      acquisitionGeneration: generation,
      cause: 'unexpected-exit',
      closedByOrca: true,
      observedAt: HOST_TEST_NOW + 50,
      reason: 'Orca stopped Codex: it tried to use a tool in a run that needs none',
      failure: agentSessionFailureFact('toolFreeRunStopped')
    })

    const rows = await exitRows(rig)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.body).toMatchObject({
      kind: 'status',
      tone: 'error',
      failure: { kind: 'toolFreeRunStopped' },
      text: 'Orca stopped Codex because it tried to use a tool in a run without tools.'
    })

    const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    expect(withNativeChatCutTurnNotices(page.page.items, { agentName: 'Codex' })).toBe(
      page.page.items
    )
  })
})
