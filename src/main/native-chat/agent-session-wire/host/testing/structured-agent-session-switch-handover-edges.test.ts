import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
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

  it.each(['cancelled', 'failed'] as const)(
    'holds through the stop acknowledgement and respects Claude’s final %s outcome',
    async (outcome) => {
      const server = new AgentHookServer()
      let now = HOST_TEST_NOW
      const current = await createRig({
        now: () => now,
        hostDeps: {
          statusSink: {
            publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
            forget: (subject) => server.dropStructuredStatus(subject),
            publishChildWork: (subject, evidence, provider) =>
              server.structuredChildWork.ingest(subject, evidence, provider),
            readChildWork: (subject) => server.structuredChildWork.views(subject),
            readChildWorkRecords: (subject) => server.structuredChildWork.records(subject)
          }
        },
        wrapAdapter: (adapter) => ({
          ...adapter,
          stopBackgroundTasks: async ({ acknowledge }) => {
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
        targetSelection: { agent: 'codex' }
      }).result
      if (!picked.ok || !('queued' in picked.value)) {
        throw new Error('expected the live command to hold the switch')
      }
      const { messageId } = picked.value.queued
      const { clientDelivery } = current.host.collaboratorsForTests()
      const [command] = clientDelivery.readChildWork(SESSION)!
      const fields = {
        turnId: 'background-tasks',
        scope: 'background-tasks',
        taskId: handle.id,
        reviewedCommand: {
          runtimeFence: 1,
          childWorkId: command.id,
          invocation: command.invocation
        }
      }
      now += 1000
      const envelope = current.envelope(fields, 'agentSession.cancel', hostTestOperationId())
      expect(
        await current.host.cancel(QUEUED_RIG_CALLER, CancelParams.parse({ envelope, ...fields }))
      ).toMatchObject({ ok: true, value: { cancelled: true } })
      expect(clientDelivery.readChildWork(SESSION)).toMatchObject([{ outcome: 'cancelled' }])
      expect(await current.sendNow(messageId)).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'backgroundTasksRunning' } }
      })

      now += 1000
      current.host.publishChildWorkEvidence(SESSION, [
        { type: 'ended', handle, observedAt: now, outcome }
      ])
      expect(clientDelivery.readChildWork(SESSION)).toMatchObject([{ outcome }])
      if (outcome === 'failed') {
        // A failed watcher can wake Claude and start more work.
        expect(await current.sendNow(messageId)).toMatchObject({
          ok: false,
          refusal: { details: { reason: 'backgroundTasksRunning' } }
        })
        expect(await current.handoff(messageId)).toBeUndefined()
        return
      }
      // A confirmed stop leaves Claude idle. No new turn will release the card.
      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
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
