// #55175 review: classing an agent's work read one SQLite statement per stamped workspace (N+1). Its
// chats, live Dispatches and workspace Tasks now take one statement each, however many there are.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readBotConversationActsForMany } from '../access/bot-conversation-acts-for'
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
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      commands: {
        automations: {
          listRuns: () => [],
          show: () => {
            throw new Error('gone')
          }
        }
      }
    }
  }
  // #87808: dropping a mixed stamp would put a teammate's chat in the owner's list.
  const stamps = db.botConversationActsFor
  stamps.recordBotConversationActsFor('chat-0', {
    actsFor: [{ kind: 'owner' }],
    automationId: 'daily'
  })
  stamps.recordBotConversationActsFor('chat-1', {
    actsFor: [
      { kind: 'owner' },
      { kind: 'person', source: 'orca', userId: 'alice', workspaceId: null, role: 'member' }
    ],
    listHolder: 'teammate:bot:alice'
  })
  const roots = ['chat-0', 'chat-1']
  const filtered = readBotConversationActsForMany(sources, roots, db, 'work-person')
  expect([...filtered.keys()]).toEqual(['chat-1'])
  expect(readBotConversationActsForMany(sources, roots).get('chat-0')).toEqual({
    actsFor: [{ kind: 'owner' }],
    automationId: 'daily'
  })
  const chats = Array.from({ length: count }, (_, i) => ({ chatId: `chat-${i}` }))
  const read = () => {
    const people = readWorkPeople(sources, { chats, dispatchIds, taskIds })
    expect(people.chats.get('chat-0')).toBe('owner')
    expect(people.chats.get('chat-1')).toEqual({ accountId: 'alice' })
  }
  expect(statementsRun(read)).toBe(3)
})
