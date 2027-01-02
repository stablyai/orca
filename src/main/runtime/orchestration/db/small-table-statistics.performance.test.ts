// #103147, #72351: counted at one row, tables were read end to end in a loop once they had grown, which blocked a server for minutes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from './orchestration-db'

it("finds a worker's Task by index after a start that counted one Task", () => {
  const dir = mkdtempSync(join(tmpdir(), 'small-table-statistics-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'orchestration.db')
  const first = new OrchestrationDb(file)
  const run = first.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  first.db.exec(`
    INSERT INTO tasks (id, run_id, spec, status) VALUES ('t', '${run.id}', 's', 'completed');
    INSERT INTO dispatch_contexts (id, run_id, task_id, status) VALUES ('d', '${run.id}', 't', 'completed');`)
  first.close()

  const db = new OrchestrationDb(file)
  onTestFinished(() => db.close())
  const prepare = vi.spyOn(db.db, 'prepare')
  expect(db.tasks.getTask('t', run.id)?.id).toBe('t')
  const plan = db.db
    .prepare(`EXPLAIN QUERY PLAN ${prepare.mock.lastCall?.[0]}`)
    .all(run.id, 't')
    .map((row) => String(row.detail))
  expect(plan.filter((step) => step.startsWith('SCAN'))).toEqual([])
})
