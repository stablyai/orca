import { expect, it, vi } from 'vitest'
import * as runtime from '../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { recordAgentSessionRuntimeEnd } from '../../../runtime/agent-session/records/agent-session-runtime-end-record'
import {
  HOST_TEST_NOW as now,
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_THREAD as threadId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'

it.each([false, true])(
  'recovers only work still held at quit (exit published: %s)',
  async (published) => {
    const run = vi.spyOn(runtime, 'agentSessionRuntimeIncarnation').mockReturnValue('first-run')
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      recoveryCapsule: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    try {
      const sent = await rig.workingSend()
      await rig.settleAccepted(sent, 'cut')
      await rig
        .journal()
        .appendItem(
          { provider: 'codex', threadId, turnId: 'turn-cut', ordinal: 1 },
          { kind: 'turn', turnId: 'turn-cut', state: 'running', startedAt: now },
          { fence: 1, turnScope: { kind: 'thread' } }
        )
      const child = rig.host.collaboratorsForTests().sessions.get(sessionId)!.child!
      if (published) {
        await rig.host.handleAdapterEvent({
          type: 'ended',
          sessionId,
          fence: child.fence,
          acquisitionGeneration: child.generation!,
          cause: 'unexpected-exit',
          reason: 'Agent process exited (code 1073807364, signal none)'
        })
        await rig.host.collaboratorsForTests().runtimeState.lifecycleBarrier(sessionId)
      }
      expect(rig.store.getRecord(sessionId)?.lease.claimStatus).toBe(
        published ? 'released' : 'live'
      )
      recordAgentSessionRuntimeEnd('quit')
      run.mockReturnValue('second-run')
      const startedAt = Date.now()
      await rig.crashRestartHostFromDisk()
      const held = rig.store
        .listHeldSessionIds()
        .filter((id) => rig.store.replacedRuntime(id)?.runtime !== undefined)
      expect(held).toEqual(published ? [] : [sessionId])
      const replaced = rig.store.replacedRuntime(sessionId)
      if (!published) {
        expect(replaced).toMatchObject({ runtime: 'first-run', runtimeEnd: 'quit' })
        // As in structured-agent-session-restart-reconcile, prove the old owner absent before opening.
        await rig.store.reconcileOnRestart({
          probe: async () => ({ outcome: 'pid-absent' }),
          now: startedAt
        })
      }
      const cuts = held.map((id) => ({ sessionId: id, crashedRuntime: replaced!.runtime! }))
      const count = await rig.host.restartResume.adoptCrashCuts(cuts, startedAt)
      if (!published) {
        const turn = (await rig.journal().reads.restartCut()).turn
        expect(turn?.body).toMatchObject({ kind: 'turn', state: 'interrupted' })
        expect(turn?.recoveredAt).toBeGreaterThanOrEqual(startedAt)
      }
      expect(count).toBe(published ? 0 : 1)
      expect(await rig.restartOffers()).toEqual(
        published ? [] : [{ sessionId, work: { kind: 'turn', id: 'turn-cut' } }]
      )
    } finally {
      run.mockRestore()
      await rig.dispose()
    }
  }
)
