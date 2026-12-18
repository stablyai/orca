import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { wakeChatWorkerAfterBackgroundExit } from './chat-worker-background-wake'

// Perf contract: skipping a background-exit wake when unread mail already exists must use an
// O(1) existence check instead of materializing every unread message row and body on main.
describe('wakeChatWorkerAfterBackgroundExit unread existence check', () => {
  const dbs: OrchestrationDb[] = []

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
  })

  function seedDispatch(unreadCount: number) {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const run = db.createRun({
      objective: 'perf',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ spec: 'watch', runId: run.id })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'orca_session_id:22222222-2222-4222-8222-222222222222',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const body = 'x'.repeat(2_048)
    for (let i = 0; i < unreadCount; i++) {
      db.insertMessage({
        from: 'term_coordinator',
        to: `dispatch:${dispatch.id}`,
        subject: `m-${i}`,
        body,
        runId: run.id
      })
    }
    return { db, dispatch }
  }

  it.each([100, 1_000])(
    'skips waking without calling getUnreadMessages when %i unread messages exist',
    (unreadCount) => {
      const { db, dispatch } = seedDispatch(unreadCount)
      const getUnreadSpy = vi.spyOn(db, 'getUnreadMessages')
      const notify = vi.fn()

      wakeChatWorkerAfterBackgroundExit(
        db,
        dispatch,
        { since: 1_700_000_000_000, commands: ['gh pr checks --watch'] },
        { notify }
      )

      expect(getUnreadSpy).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
      const wakeRows = db.db
        .prepare('SELECT 1 FROM messages WHERE to_handle = ? AND from_handle = ?')
        .all(`dispatch:${dispatch.id}`, BACKGROUND_WAKE_SENDER)
      expect(wakeRows).toEqual([])
    }
  )

  it('wakes an empty mailbox exactly once', () => {
    const { db, dispatch } = seedDispatch(0)
    const notify = vi.fn()

    wakeChatWorkerAfterBackgroundExit(
      db,
      dispatch,
      { since: 1_700_000_000_000, commands: ['gh pr checks --watch'] },
      { notify }
    )

    expect(notify).toHaveBeenCalledTimes(1)
    const wakeRows = db.db
      .prepare('SELECT from_handle, body FROM messages WHERE to_handle = ?')
      .all(`dispatch:${dispatch.id}`)
    expect(wakeRows).toHaveLength(1)
  })
})
