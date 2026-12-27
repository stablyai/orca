// #55175 review: classing an agent's work read one SQLite statement per stamped workspace (N+1). Its
// chats, live Dispatches and workspace Tasks now take one statement each, however many there are.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readWorkPeople } from './work-person'

let directory: string
let db: OrchestrationDb
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'work-person-perf-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

/** How many statements `read` prepares against the database, one per read it makes. */
function statementsRun(read: () => void): number {
  const prepare = db.db.prepare
  let runs = 0
  db.db.prepare = function (this: typeof db.db, ...args: Parameters<typeof prepare>) {
    runs += 1
    return prepare.apply(this, args)
  }
  try {
    read()
  } finally {
    db.db.prepare = prepare
  }
  return runs
}

it('classes any number of chats, Dispatches and workspaces in three statements', () => {
  const count = 1000
  const taskIds: string[] = []
  const dispatchIds: string[] = []
  for (let i = 0; i < count; i += 1) {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `w${i}` })
    taskIds.push(task.id)
    dispatchIds.push(
      db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `term-${i}`,
        creator: { kind: 'system', starter: 'account:acct-alice' },
        maxDepth: Number.MAX_SAFE_INTEGER
      }).id
    )
  }
  const sources = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    showAutomation: () => {
      throw new Error('gone')
    }
  }
  const chats = Array.from({ length: count }, (_, i) => ({ chatId: `chat-${i}` }))
  expect(statementsRun(() => readWorkPeople(sources, { chats, dispatchIds, taskIds }))).toBe(3)
})
