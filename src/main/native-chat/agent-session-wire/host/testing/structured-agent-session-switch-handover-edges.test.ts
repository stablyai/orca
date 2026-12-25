import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionAcquisitionRootExitObservedError } from '../../acquisition/structured-agent-session-acquisition-errors'
import type { AgentSessionCloseObserver } from '../../providers/structured-agent-session-adapter-stop'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionStopNote } from '#shared/agent-session/view/structured-agent-session-stop-note-identity'
import { CancelParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      ...hostDeps
    }
  })
  return rig
}

async function card(current: QueuedMessageTestRig, messageId: string) {
  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  return journal ? journal.queuedMessages.get(messageId) : null
}

const uncertain = ['tree', 'kill', 'missing', 'lost', 'live', 'conflict', 'closeError'] as const
function isUncertainClose(value: string): value is (typeof uncertain)[number] {
  return uncertain.some((scenario) => scenario === value)
}

async function closeSource(outcome: string, observe?: AgentSessionCloseObserver) {
  if (outcome === 'closeError') {
    throw new Error('transport unavailable')
  }
  if (outcome === 'conflict') {
    observe?.({ root: 'exited', workload: 'exited' })
    throw new AgentSessionAcquisitionRootExitObservedError(new Error('tree cleanup failed'))
  }
  if (outcome === 'kill') {
    throw new AgentSessionAcquisitionRootExitObservedError(new Error('signalled'), 'kill-delivered')
  }
  if (outcome === 'tree') {
    observe?.({ root: 'exited', workload: 'unverifiable' })
    throw new AgentSessionAcquisitionRootExitObservedError(new Error('root only'))
  }
  if (outcome !== 'missing') {
    observe?.({
      root: 'exited',
      workload: outcome === 'live' ? 'live' : 'exited',
      ...(outcome === 'lost' ? { outcomeLost: true } : {})
    })
  }
  return true
}

async function expectPausedSwitch(current: QueuedMessageTestRig, messageId: string) {
  expect(await current.queuePause()).toMatchObject({ reason: 'restarted' })
  expect(await current.handoff(messageId)).toBeUndefined()
  expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(
    page.ok &&
      page.page.items.some(
        ({ itemId, body }) =>
          isStructuredAgentSessionStopNote(itemId) &&
          body.kind === 'status' &&
          body.tone === 'warning'
      )
  ).toBe(true)
}

describe('send-bound in-chat switching edge invariants', () => {
  it('gate-off skips custody checks while gate-on queues picked sends when work is owed', async () => {
    let owed = false
    const hasOpenDispatch = vi.fn(() => owed)
    const current = await createRig({ hostDeps: { hasOpenDispatch } })

    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    hasOpenDispatch.mockClear()

    gate.released = false
    const gateOffSend = await current.send('Gate off pick', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(gateOffSend).toMatchObject({ ok: true, value: { submission: {} } })
    expect(hasOpenDispatch).not.toHaveBeenCalled()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
    await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'off')

    gate.released = true
    owed = true
    const queuedPick = await current.send('Queued while owed', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(queuedPick).toMatchObject({ ok: true, value: { queued: {} } })
    expect(hasOpenDispatch).toHaveBeenCalledTimes(1)

    if (!queuedPick.ok || !('queued' in queuedPick.value)) {
      throw new Error('expected a queued pick')
    }
    const { messageId } = queuedPick.value.queued
    const deliveries = current.dispatch.mock.calls.length
    expect(await current.sendNow(messageId)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(await current.handoff(messageId)).toBeUndefined()
    expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })

    // Send all also refuses a cross-agent batch while the worker task is open, leaving both cards intact.
    const secondPick = await current.send('Second queued while owed', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    if (!secondPick.ok || !('queued' in secondPick.value)) {
      throw new Error('expected a second queued pick')
    }
    const secondId = secondPick.value.queued.messageId
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages || page.page.queuedMessages.length !== 2) {
      throw new Error('expected two queued picks')
    }
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const batchId = hostTestOperationId()
    expect(
      await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', batchId),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        batch
      })
    ).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(await current.handoff(messageId)).toBeUndefined()
    expect(await current.handoff(secondId)).toBeUndefined()
    expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })
    expect(await card(current, secondId)).toMatchObject({ state: 'waiting' })

    owed = false
    expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it.each([
    'cancelled',
    'failed',
    'retire',
    'wake',
    'codex',
    'replacement',
    'manual',
    ...uncertain
  ] as const)(
    'releases a held switch only after confirmed cancellation or retirement of its exact source (%s)',
    async (outcome) => {
      const unconfirmed = isUncertainClose(outcome)
      const fromCodex = outcome === 'codex' || outcome === 'tree' || outcome === 'kill'
      const targetAgent = fromCodex ? 'claude' : 'codex'
      const server = new AgentHookServer()
      let now = HOST_TEST_NOW
      let scheduled = false
      let duringLookup: 'schedule' | 'offline' | 'disabled' | undefined
      let generation: string | undefined = 'generation-1'
      let taskStops = 0
      let closeOutcome: string = outcome
      const current = await createRig({
        agent: fromCodex ? undefined : 'claude',
        now: () => now,
        hostDeps: {
          resolveSwitchAccountHome: async () => {
            if (duringLookup === 'offline') {
              throw new Error('destination unavailable')
            }
            if (duringLookup === 'disabled') {
              gate.released = false
            }
            if (duringLookup === 'schedule') {
              scheduled = true
            }
            return fromCodex ? claudeHome : codexHome
          },
          statusSink: {
            publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
            forget: (subject) => server.dropStructuredStatus(subject),
            publishChildWork: (subject, evidence, provider) =>
              server.structuredChildWork.ingest(subject, evidence, provider),
            readChildWork: (subject) => server.structuredChildWork.views(subject),
            readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
            readChildWorkRecords: (subject) => server.structuredChildWork.records(subject)
          }
        },
        wrapAdapter: (adapter) => ({
          ...adapter,
          closeSession: (_id, observe) => closeSource(closeOutcome, observe),
          backgroundTaskStops: () => ({
            supportsTaskStop: true,
            supportsStopAll: true,
            hasLiveSchedule: scheduled,
            switchGeneration: generation
          }),
          stopBackgroundTasks: async ({ acknowledge }) => {
            taskStops++
            acknowledge?.({ taskId: 'watch' })
            return { cancelled: true }
          }
        })
      })
      await current.settleAccepted(await current.workingSend(), 'first')
      const handle = { idKind: 'task_id', id: 'watch' } as const
      now += 1000
      current.host.publishChildWorkEvidence(SESSION, [
        {
          type: 'live',
          observedAt: now,
          child: {
            handle,
            kind: 'command',
            name: 'watch',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
      const picked = await current.send('Switch after stop', undefined, {
        targetSelection: { agent: targetAgent }
      }).result
      if (!picked.ok || !('queued' in picked.value)) {
        throw new Error('expected the live command to hold the switch')
      }
      const { messageId } = picked.value.queued
      const { clientDelivery } = current.host.collaboratorsForTests()
      const [command] = clientDelivery.readChildWork(SESSION)!
      if (outcome === 'manual') {
        const fields = { turnId: 'background-tasks', scope: 'background-tasks', taskId: handle.id }
        const envelope = current.envelope(fields, 'agentSession.cancel', hostTestOperationId())
        expect(
          CancelParams.safeParse({
            envelope,
            ...fields,
            reviewedCommand: {
              runtimeFence: 1,
              childWorkId: command.id,
              invocation: command.invocation
            }
          }).success
        ).toBe(false)
        expect(
          await current.host.cancel(QUEUED_RIG_CALLER, CancelParams.parse({ envelope, ...fields }))
        ).toMatchObject({ ok: true, value: { cancelled: true } })
        expect(taskStops).toBe(1)
      }
      expect(await current.sendNow(messageId)).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'backgroundTasksRunning' } }
      })

      if (
        unconfirmed ||
        outcome === 'retire' ||
        outcome === 'replacement' ||
        outcome === 'codex' ||
        outcome === 'wake'
      ) {
        if (outcome === 'wake' || fromCodex) {
          const other = { ...handle, id: 'other' }
          current.host.publishChildWorkEvidence(SESSION, [
            {
              type: 'live',
              observedAt: ++now,
              child: {
                handle: other,
                kind: 'command',
                name: 'other',
                residency: 'background',
                state: 'working',
                stoppable: true
              }
            },
            { type: 'ended', handle: other, observedAt: ++now, outcome: 'failed' }
          ])
          expect(clientDelivery.readChildWork(SESSION)).toContainEqual(
            expect.objectContaining({ outcome: 'failed', settledAt: now })
          )
        }
        const review = {
          runtimeFence: 1,
          sourceGeneration: 'generation-1',
          messageId,
          targetAgent,
          bodyFingerprint: (await card(current, messageId))!.fingerprint,
          commands: [
            { providerId: handle.id, childWorkId: command.id, invocation: command.invocation }
          ]
        }
        const end = (endForSwitch = review, desktop = true, consent = true) => {
          const payload = { turnId: 'queued-switch', scope: 'background-tasks', endForSwitch }
          const request = current.envelope(payload, 'agentSession.cancel', hostTestOperationId())
          return current.host.cancel(
            { ...QUEUED_RIG_CALLER, userClient: desktop ? 'desktop' : 'mobile' },
            CancelParams.parse({ envelope: request, ...payload }),
            consent ? { canEndForSwitch: true } : {}
          )
        }
        expect(await end(review, true, false)).toMatchObject({
          ok: true,
          value: { cancelled: false }
        })
        expect(await end(review, false)).toMatchObject({ ok: true, value: { cancelled: false } })
        expect(await end({ ...review, bodyFingerprint: '0'.repeat(64) })).toMatchObject({
          ok: true,
          value: { cancelled: false }
        })
        if (outcome === 'retire') {
          gate.released = false
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          gate.released = true
          expect(await end({ ...review, sourceGeneration: 'previous' })).toMatchObject({
            ok: true,
            value: { cancelled: false }
          })
          generation = undefined
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          generation = 'reconnected'
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          generation = 'generation-1'
          expect(
            await end({ ...review, commands: [...review.commands, ...review.commands] })
          ).toMatchObject({ ok: true, value: { cancelled: false } })
          // A schedule can appear after consent while resolving the destination.
          duringLookup = 'offline'
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          duringLookup = 'disabled'
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          gate.released = true
          duringLookup = 'schedule'
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          expect(scheduled).toBe(true)
          expect(await current.handoff(messageId)).toBeUndefined()
          duringLookup = undefined
          scheduled = false
        }
        if (outcome === 'replacement') {
          current.host.publishChildWorkEvidence(SESSION, [
            { type: 'removed', handle, observedAt: ++now },
            {
              type: 'live',
              observedAt: ++now,
              child: {
                handle,
                kind: 'command',
                name: 'new',
                residency: 'background',
                state: 'working',
                stoppable: true
              }
            }
          ])
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          expect(await current.handoff(messageId)).toBeUndefined()
          expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
          // Reusing the provider id needs a fresh review, even for a respawned watcher.
          const next = clientDelivery
            .readChildWork(SESSION)!
            .find((run) => run.membership === 'live')!
          review.commands = [
            { providerId: handle.id, childWorkId: next.id, invocation: next.invocation }
          ]
        }
        if (outcome === 'wake') {
          // Only Claude owes the failed watcher's follow-up, even with another command still live.
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          expect(
            current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.generation
          ).toBe(generation)
          expect(await current.handoff(messageId)).toBeUndefined()
          expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })
          expect(taskStops).toBe(0)
          const identity = { provider: 'claude', sessionId: THREAD, uuid: 'wake' } as const
          const turn = { kind: 'turn', turnId: 'wake', startedAt: ++now } as const
          const scope = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          const events = current.providerEvents()
          events.appendItem(identity, { ...turn, state: 'running' }, scope)
          await current.host.flushStreamedEvents(SESSION)
          expect(await end()).toMatchObject({ ok: true, value: { cancelled: false } })
          events.appendItem(
            identity,
            {
              ...turn,
              state: 'completed',
              outcome: 'success',
              completedAt: ++now
            },
            scope
          )
          await current.host.flushStreamedEvents(SESSION)
        }
        if (outcome === 'closeError') {
          try {
            expect(await end()).toMatchObject({ ok: false })
            expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toMatchObject(
              {
                generation,
                close: { evictedBy: 'agent-switch' }
              }
            )
          } finally {
            // Allow teardown to close the still-owned writer once the transport recovers.
            closeOutcome = 'retire'
          }
          await expectPausedSwitch(current, messageId)
          expect(current.dispatch.mock.calls).toHaveLength(1)
          return
        }
        const first = end()
        const duplicate = end()
        expect(await first).toMatchObject({ ok: true, value: { cancelled: !unconfirmed } })
        const again = await duplicate
        expect(again.ok && again.value.cancelled).toBe(false)
        if (unconfirmed) {
          await expectPausedSwitch(current, messageId)
          if (outcome === 'tree') {
            await current.crashRestartHostFromDisk()
            await expectPausedSwitch(current, messageId)
          }
          expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
        }
        expect(taskStops).toBe(0)
      } else {
        now += 1000
        const final = outcome === 'manual' ? 'cancelled' : outcome
        current.host.publishChildWorkEvidence(SESSION, [
          { type: 'ended', handle, observedAt: now, outcome: final }
        ])
        expect(clientDelivery.readChildWork(SESSION)).toMatchObject([{ outcome: final }])
        if (outcome === 'failed') {
          // A failed watcher can wake Claude and start more work.
          expect(await current.sendNow(messageId)).toMatchObject({
            ok: false,
            refusal: { details: { reason: 'backgroundTasksRunning' } }
          })
          expect(await current.handoff(messageId)).toBeUndefined()
          return
        }
      }
      // A confirmed stop leaves Claude idle. No new turn will release the card.
      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
      expect(current.store.getRecord(SESSION)?.provider).toBe(targetAgent)
      expect(current.dispatch.mock.calls[1]![0].clientMessageId).toBe(
        await current.handoffId(messageId)
      )
    }
  )

  it('refuses cross-agent sendNow during a running worker turn and queues/refuses while child work owes a wake-up', async () => {
    let owed = true
    let childWork: AgentChildWorkView[] = []
    const current = await createRig({
      hostDeps: {
        hasOpenDispatch: () => owed,
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    })
    const running = await current.workingSend()
    const picked = await current.send('Switch while worker runs', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!picked.ok || !('queued' in picked.value)) {
      throw new Error('expected pick to queue while worker runs')
    }
    expect(await current.sendNow(picked.value.queued.messageId)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(current.interruptTurn).not.toHaveBeenCalled()

    await current.settleAccepted(running, 'running')
    expect(
      await current.host.queuedMessageDelete(QUEUED_RIG_CALLER, {
        envelope: current.envelope(
          { messageId: picked.value.queued.messageId },
          'agentSession.queuedMessageDelete',
          hostTestOperationId()
        ),
        messageId: picked.value.queued.messageId
      })
    ).toMatchObject({ ok: true, value: { deleted: true } })

    // Worker task ended, but settled child work still owes the current agent a wake-up turn.
    owed = false
    childWork = [
      childRecord({ id: 'bg-1', kind: 'command', state: 'done', settledAt: HOST_TEST_NOW + 60_000 })
    ]
    const bgPick = await current.send('Switch while background task owes wake-up', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(bgPick).toMatchObject({ ok: true, value: { queued: {} } })
    if (!bgPick.ok || !('queued' in bgPick.value)) {
      throw new Error('expected pick to queue while child work owes wake-up')
    }
    expect(await current.sendNow(bgPick.value.queued.messageId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    expect(await current.handoff(bgPick.value.queued.messageId)).toBeUndefined()

    // Once the owed wake-up clears, the queued drain automatically switches and dispatches.
    childWork = []
    const deliveries = current.dispatch.mock.calls.length
    current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })
})
