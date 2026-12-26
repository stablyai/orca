import { expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { rig } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import { HOST_TEST_SESSION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { writeWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { worker } from './chat-worker-move.test-fixture'
import { workerRestartChats } from './interrupted-chat-worker'
import { reportWorkerStopsAcrossRestart } from './restart-worker-stop-report'

function seed(db: OrchestrationDb, count: number, paired: boolean) {
  const run = db.runs.createRun({
    objective: 'check workers',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
  })
  for (let i = 0; i < count; i++) {
    const id = testOrcaSessionId(`7a1c3e55-2b8d-4f90-9c16-${String(i).padStart(12, '0')}`)
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    if (!paired) {
      const dispatch = createRootDispatch(db, taskId, formatOrcaSessionAddress(id))
      writeWorkerPresence(db, dispatch.id, {
        presence: 'working',
        generation: 1,
        fence: null,
        report: null,
        reportedGeneration: null,
        reportedMailCount: null
      })
      continue
    }
    const dispatchId = `remote-${i}`
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId,
      taskId,
      homePeerFingerprint: 'peer',
      protocolVersion: 99,
      runtimeEpoch: 'epoch',
      mutationReceipt: {
        callerFingerprint: 'peer',
        requestId: dispatchId,
        method: 'attach',
        payloadHash: 'hash'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId,
      terminalHandle: mintStructuredWorkerHandle(),
      paneKey: mintStructuredWorkerPaneKey(id),
      processIncarnation: structuredWorkerProcessIncarnation(id),
      worktreeId: 'w',
      effects: [],
      setupState: 'not_applicable'
    })
    db.remoteAttachments.recordRemoteAttachmentStage({ dispatchId, stage: 'ready', state: 'ready' })
  }
}

for (const paired of [false, true]) {
  it.each([100, 1000])(
    `filters saved stops and limits concurrent chat opens for %i workers, paired=${paired}`,
    async (count) => {
      const w = await worker()
      vi.spyOn(rig.host, 'send').mockRejectedValueOnce(new Error('before admission'))
      await rig.host.moveAccount(w.input)
      const record = rig.store.getConversation(HOST_TEST_SESSION)!
      const stop = (await rig.journal().stopMarks.latest()) ?? null
      expect(stop?.event.reason).toBe('host-stop')
      const db = new OrchestrationDb(':memory:')
      try {
        seed(db, count, paired)
        // Replay the same released chat at each address without creating a thousand providers.
        vi.spyOn(rig.store, 'getConversation').mockImplementation((sessionId) => ({
          ...record,
          sessionId
        }))
        const point = vi.spyOn(rig.host.deps.journalDatabase.readers, 'point')
        const chats = workerRestartChats(rig.host, true, new Set())
        for (const interrupted of [false, true]) {
          point
            .mockClear()
            .mockResolvedValue({ kind: 'latest-stop', stop: interrupted ? stop : null })
          let active = 0
          let peak = 0
          let opens = 0
          await reportWorkerStopsAcrossRestart({
            db,
            reportDeps: { ...w.deps, getDb: () => db },
            reportRestingPane: async () => {},
            reportUnconfirmedStart: async () => {},
            chats: {
              ...chats,
              stoppedTurn: async () => undefined,
              open: async () => {
                opens++
                peak = Math.max(peak, ++active)
                await Promise.resolve()
                active--
              }
            }
          })
          expect(point).toHaveBeenCalledTimes(count)
          expect(opens).toBe(interrupted ? count : 0)
          expect(peak).toBe(interrupted ? 4 : 0)
        }
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
  )
}
