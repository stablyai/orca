import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { dispatchItemLinkRefs } from './dispatch-item-link-refs'

it('finds the original item link from a long dispatch chain and terminates on a cycle', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const ids: string[] = []
    const setParent = db.db.prepare(
      'UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?'
    )
    for (let i = 0; i <= 100; i++) {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Linked worker' })
      const dispatch = createRootDispatch(db, task.id, `worker-${i}`)
      const parent = ids.at(-1)
      if (parent) {
        setParent.run(parent, dispatch.id)
      }
      ids.push(dispatch.id)
    }
    const latest = ids[100]!
    expect(new Set(dispatchItemLinkRefs(db, latest))).toEqual(new Set(ids))
    setParent.run(latest, ids[0]!)
    expect(new Set(dispatchItemLinkRefs(db, latest))).toEqual(new Set(ids))
  } finally {
    db.close()
  }
})

it('matches a transferred terminal only for links whose worker moved with it', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const start = (name: string) => {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: name })
      return createRootDispatch(db, task.id, name).id
    }
    const first = start('first')
    const second = start('second')
    const current = start('current')
    const resource = db.db.prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle)
       VALUES (?, ?, ?, ?, ?)`
    )
    resource.run('shared', first, current, JSON.stringify([first, second]), 'term_shared')
    resource.run('replacement', first, first, '[]', 'term_replacement')
    expect(new Set(dispatchItemLinkRefs(db, current))).toEqual(new Set([second, current]))
  } finally {
    db.close()
  }
})
