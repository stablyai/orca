import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { setWorkspace } from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { selectOwnedMail } from '../runtime/orchestration/structured-mail-owner-narrowing'
import { room, setup } from './bot-group-recovery.test-fixture'
import { narrowGroupMailBatch } from './bot-group-peer-requests'

it('retires known D41 reports at cutoff 42 and preserves only E43 and unbound mail across reopen', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-retire-')))
  const file = join(dir, 'isolated.db')
  let db = new OrchestrationDb(file)
  onTestFinished(() => {
    db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const open = () =>
    setup({ getOrchestrationDb: () => db, getExistingOrchestrationDbForReceipts: () => db }).groups
  let groups = open()
  const group = room(randomUUID())
  groups.store.put(group)
  const serviceId = randomUUID()
  await setWorkspace(
    groups,
    {
      serviceId,
      canExecute: () => true,
      canManage: () => true,
      resolve: () => ({ path: dir, visible: true, local: true, isHome: false })
    },
    group.id,
    { kind: 'folder', id: `folder:${randomUUID()}`, serviceId },
    0
  )
  const post = (n: number) =>
    groups.store.append({
      id: `root${n}`,
      groupId: group.id,
      text: 'check',
      createdAt: n,
      author: { kind: 'owner' },
      turns: [
        {
          ...group.members[0],
          agent: 'codex',
          avatar: null,
          botName: 'Scout',
          operationId: `op${n}`
        }
      ]
    })
  for (let i = 1; i <= 40; i++) {
    post(i)
  }
  const first = post(41)
  expect(first.sequence).toBe(41)
  const sid = first.turns[0].sessionId
  const to = `orca_session_id:${sid}`
  const runId = db.createRun({
    objective: 'test',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const start = (op?: string) => {
    const id = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 4,
      taskSpec: 'w',
      taskRunId: runId,
      startOptions: {}
    }).dispatch.id
    if (op) {
      groups.store.bindWorker(id, op)
    }
    return id
  }
  const report = (id: string) =>
    db.insertMessage({ runId, from: `dispatch:${id}`, to, subject: 'done', type: 'worker_done' })
  const old = start('op41')
  post(42)
  groups.store.put({ ...group, members: [{ ...group.members[0], stoppedThroughSequence: 42 }] })
  expect(post(43).turns[0].sessionId).toBe(sid)
  const late = report(old),
    duplicate = report(old),
    missing = report(start()),
    fresh = report(start('op43'))
  const select = () =>
    selectOwnedMail(
      {
        host: { narrowBatch: (s, rows) => narrowGroupMailBatch(groups, s, rows) },
        resolveStructuredTarget: () => ({ sessionId: sid }),
        getMessageWaiters: () => undefined
      },
      { sessionId: sid, mailboxHandle: to, db, offerable: () => true, reservedTypes: undefined }
    )
  expect(((await select()) ?? []).map((m) => m.id)).toEqual([fresh.id])
  db.markAsDelivered([fresh.id], to)
  const view = new DatabaseSync(file, { readOnly: true })
  try {
    const verify = () => {
      const row = view
        .prepare(
          'SELECT m.id,m.sequence,o.operation_id FROM bot_group_worker_operations w JOIN bot_group_operations o USING(operation_id) JOIN bot_group_messages m ON m.id=o.message_id WHERE w.dispatch_id=?'
        )
        .get(old)
      const state = [late, duplicate, missing, fresh].map(
        (m) =>
          !!view.prepare('SELECT delivered_at FROM messages WHERE id=?').get(m.id)?.delivered_at
      )
      console.log({
        row,
        state,
        sid,
        cut: groups.store.memberOf(sid)?.member.stoppedThroughSequence
      })
      expect(row).toMatchObject({ id: 'root41', sequence: 41, operation_id: 'op41' })
      expect(state).toEqual([true, true, false, true])
      expect(view.prepare('SELECT count(*) n FROM bot_group_operations').get()?.n).toBe(43)
    }
    verify()
    db.close()
    db = new OrchestrationDb(file)
    groups = open()
    expect(await select()).toEqual([])
    verify()
  } finally {
    view.close()
  }
})
