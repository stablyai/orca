import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { readTaskAttempts } from './task-attempts'

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function attempt(orchestration: OrchestrationDb, taskId: string, handle: string): string {
  const id = orchestration.createDispatchContext({
    taskId,
    assigneeHandle: handle,
    creator: { kind: 'session', orcaSessionId: testOrcaSessionId('attempts-creator') },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
  orchestration.failDispatch(id, 'boom')
  return id
}

it("keeps a Task's attempts in write order across a VACUUM", () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-task-attempts-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'flaky' }).id
  const ids: string[] = []
  for (let index = 0; index < 3; index += 1) {
    // Other Tasks' Dispatches in between, removed again, leave gaps a VACUUM may close.
    const other = orchestration.createTask({ runId: 'run_legacy_local', spec: `other ${index}` }).id
    const gap = attempt(orchestration, other, `term_gap_${index}`)
    ids.push(attempt(orchestration, task, `term_try_${index}`))
    orchestration.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(gap)
  }
  const order = () =>
    [...(readTaskAttempts(orchestration, [task]).get(task) ?? [])]
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map((entry) => entry.id)
  expect(order()).toEqual(ids)

  orchestration.db.exec('VACUUM')
  expect(order()).toEqual(ids)
})
