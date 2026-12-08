import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  createRootDispatch,
  reattachDispatchConsumer
} from '../runtime/orchestration/db/root-dispatch-test-fixture'
import { knowledgeRemoteWorkerContext } from './knowledge-remote-worker-context'

it('derives a helper root from persisted peer-Run lineage and fences changes to its local process generation', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const peer = db.admitPeerRun({
      peerFingerprint: 'home-credential',
      peerRun: {
        runId: 'run_home',
        conversationId: 'peerconv_seeded',
        label: 'Seeded home'
      }
    })
    const task = db.createTask({ runId: peer.run_id, spec: 'Root work' })
    const root = createRootDispatch(
      db,
      task.id,
      'term_root',
      'pane_root',
      'token-root',
      'process-root'
    )
    const childTask = db.createTask({ runId: peer.run_id, spec: 'Helper work' })
    const child = db.createDispatchContext({
      taskId: childTask.id,
      assigneeHandle: 'term_child',
      assigneePaneKey: 'pane_child',
      processIncarnation: 'process-child',
      creator: { kind: 'terminal', handle: 'term_root' },
      maxDepth: 4
    })
    const runtime = { getOrchestrationDb: () => db }
    const captured = knowledgeRemoteWorkerContext(runtime, 'term_child', 'pane_child', () => {})
    expect(captured?.rootDispatchId).toBe(root.id)
    expect(captured?.dispatchId).toBe(child.id)
    expect(captured?.peerFingerprint).toBe('home-credential')
    expect(captured?.conversationId).toBe('peerconv_seeded')
    reattachDispatchConsumer(db, {
      dispatchId: child.id,
      paneKey: 'pane_child',
      processIncarnation: 'replacement-process'
    })
    expect(() => captured?.assertCurrent()).toThrow('revoked')
    const current = knowledgeRemoteWorkerContext(runtime, 'term_child', 'pane_child', () => {})
    db.closePeerRun(peer.run_id)
    expect(() => current?.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})
