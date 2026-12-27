import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { importRemoteOwnedItem } from '../../../../orchestration/db/remote-owned/remote-owned-import'
import {
  openRemoteRunLink,
  remoteServerPin
} from '../../../../orchestration/db/remote-owned/remote-run-links'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const paired = {
  environmentId: 'env_s',
  name: 'Build Box',
  peerFingerprint: 'fingerprint_server',
  homePeerFingerprint: 'fingerprint_home',
  pairingRevision: 1
}
const paneKey = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

it('sends the coordinator on another Orca the refusal, never the mail that was refused', async () => {
  const harness = createOrchestrationRpcHarness()
  const server = harness.setup(false)
  const home = new OrchestrationDb(':memory:')
  const pane = vi.spyOn(server.runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(paneKey)
  const incarnation = vi
    .spyOn(server.runtime.parts.records, 'getTerminalProcessIncarnation')
    .mockReturnValue('test:worker:1')
  try {
    const homeRun = home.runs.createRun({
      objective: 'Build',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const link = openRemoteRunLink(home, homeRun.id, paired)
    const peer = server.db.peerRuns.admitPeerRun({
      peerFingerprint: paired.homePeerFingerprint,
      peerRun: { runId: homeRun.id, conversationId: link.conversation_id, label: 'Home' }
    })
    const task = server.db.tasks.createTask({ runId: peer.run_id, spec: 'Build' })
    const { dispatch } = server.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      taskId: task.id,
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    server.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey,
      processIncarnation: 'test:worker:1',
      worktreeId: 'worktree',
      effects: [],
      setupState: 'not_applicable'
    })
    server.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    const send = (type: string, subject: string, payload: object) =>
      harness.call(
        'orchestration.send',
        {
          from: 'term_worker',
          to: `run:${peer.run_id}`,
          type,
          subject,
          payload: JSON.stringify(payload)
        },
        { runtime: server.runtime }
      )

    await send('decision_gate', 'Pick one', { taskId: 'task_wrong' })
    await send('decision_gate', 'Real gate', { taskId: task.id })
    await send('worker_done', 'Done', {
      taskId: 'task_wrong',
      dispatchId: dispatch.id,
      outcome: 'succeeded'
    })
    for (const item of server.db.relayAcks.listPendingFederationRelay(
      link.conversation_id,
      'to_home'
    )) {
      expect(item.byte_count).toBe(item.payload.length)
      importRemoteOwnedItem(home, remoteServerPin(paired), {
        conversationId: item.dispatch_id,
        sequence: item.sequence,
        messageId: item.message_id,
        kind: item.kind,
        payload: item.payload
      })
    }

    const mail = home.inbox.getUnreadMessages(`run:${homeRun.id}`)
    expect(mail.map(({ type, subject, priority }) => ({ type, subject, priority }))).toEqual([
      { type: 'status', subject: 'Rejected decision_gate: Pick one', priority: 'high' },
      { type: 'decision_gate', subject: 'Real gate', priority: 'normal' },
      { type: 'worker_done', subject: 'Rejected worker_done: Done', priority: 'high' }
    ])
    expect(mail[0]?.body).toContain('Task task_wrong does not belong to Dispatch')
    expect(JSON.parse(mail[2]?.payload ?? '{}')).toMatchObject({
      _orcaLifecycleRejection: { code: 'unknown_task' }
    })
  } finally {
    pane.mockRestore()
    incarnation.mockRestore()
    home.close()
    harness.cleanup()
  }
})
