import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { reportWorkerTurnFailure } from './worker-turn-failure-report'

// PR #54368: a paired coordinator gets one final state before the failed worker's mail.
it.each([10, 100])('queues one final state per failed worker across %i failures', (count) => {
  const db = new OrchestrationDb(':memory:')
  try {
    const conversationId = 'peerconv_failure'
    const { run_id: runId } = db.admitPeerRun({
      peerFingerprint: 'home',
      peerRun: { runId: 'run_home', conversationId, label: 'Home' }
    })
    const workers = Array.from({ length: count }, (_, i) => {
      const task = db.createTask({ runId, spec: 'Review a patch' })
      const { dispatch } = db.createStartingWorkerDispatch({
        taskId: task.id,
        creator: { kind: 'system' },
        maxDepth: 10,
        startOptions: {}
      })
      const from = `term_worker_${i}`
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: from,
        paneKey: `tab:${i}`,
        processIncarnation: from,
        hostScope: 'local',
        worktreeId: 'fixture',
        terminalOwnership: 'created',
        effects: [],
        setupState: 'not_applicable'
      })
      db.markWorkerDispatchReady(dispatch.id)
      return { dispatch: db.getDispatchContextById(dispatch.id)!, from }
    })
    const watermark = db.db.prepare(`SELECT MAX(sequence) AS seq FROM federation_relay_items`)
    const afterStart = Number(watermark.get()?.seq)
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    for (const { dispatch, from } of workers) {
      const target = { kind: 'local' as const, dispatch }
      const error = { from, text: 'The response stream closed.' }
      reportWorkerTurnFailure(db, target, error, deps)
      reportWorkerTurnFailure(db, target, error, deps)
    }

    const items = db.db
      .prepare(`SELECT kind, payload FROM federation_relay_items
        WHERE dispatch_id = ? AND sequence > ? ORDER BY sequence`)
      .all(conversationId, afterStart)
    expect(items).toHaveLength(2 * count)
    for (const [index, { dispatch }] of workers.entries()) {
      const state = items[2 * index]!
      const mail = items[2 * index + 1]!
      expect(state.kind).toBe('worker_state')
      expect(JSON.parse(String(state.payload))).toMatchObject({
        dispatch: { id: dispatch.id, status: 'failed', workerState: 'failed' },
        task: { status: 'failed' },
        correctedUnobservedPrompt: false
      })
      expect(mail.kind).toBe('worker_mail')
      expect(JSON.parse(String(mail.payload))).toMatchObject({
        dispatchId: dispatch.id,
        message: { type: 'worker_done' }
      })
    }
  } finally {
    db.close()
  }
})
