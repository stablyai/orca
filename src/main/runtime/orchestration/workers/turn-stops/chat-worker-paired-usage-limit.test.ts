import { afterEach, expect, it } from 'vitest'
import { HOST_TEST_NOW as NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { disposeWorker, SESSION, startWorker } from './chat-worker-exit-reporting.test-fixture'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'

afterEach(disposeWorker)

it('wakes a paired worker’s home coordinator once for a scheduled usage limit', async () => {
  const home = new OrchestrationDb(':memory:')
  try {
    const { id: homeRunId } = home.createRun({
      objective: 'collect a report',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const server = {
      environmentId: 'env_worker',
      name: 'Worker host',
      peerFingerprint: 'fp_worker',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const link = openRemoteRunLink(home, homeRunId, server)
    const conversationId = link.conversation_id
    const worker = await startWorker({
      autoContinue: { enabled: true },
      peerRun: { runId: homeRunId, conversationId, label: 'Home' }
    })
    reserveRemotePlacement(home, {
      link,
      taskId: worker.task.id,
      requestKey: 'start',
      create: { spec: worker.task.spec },
      creator: { kind: 'system' }
    })
    recordRemoteStart(home, {
      conversationId,
      taskId: worker.task.id,
      dispatchId: worker.dispatch.id,
      peerRunId: worker.dispatch.run_id,
      requestKey: 'start'
    })

    await worker.finishAtUsageLimit()
    expect(await worker.readReports()).toMatchObject([
      { failureKind: 'usageLimitReached', continuesAt: new Date(NOW + 60_000).toISOString() }
    ])
    observeChatWorkerWorking(SESSION, worker.deps)
    await worker.finishAtUsageLimit('continued')
    expect(await worker.readReports()).toHaveLength(1)
    expect(worker.database.getDispatchContextById(worker.dispatch.id)?.progress_note).toBeNull()

    const pending = worker.database.listPendingFederationRelay(conversationId, 'to_home')
    const importMail = () =>
      pending
        .map((item) =>
          importRemoteOwnedItem(home, remoteServerPin(server), {
            conversationId,
            sequence: item.sequence,
            messageId: item.message_id,
            kind: item.kind,
            payload: item.payload
          })
        )
        .filter(Boolean)
    expect(importMail()).toEqual([{ to: `run:${homeRunId}`, type: 'escalation' }])
    expect(importMail()).toEqual([])
  } finally {
    home.close()
  }
})
