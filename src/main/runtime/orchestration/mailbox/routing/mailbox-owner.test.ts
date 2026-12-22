import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { OrchestrationMailboxOwner, type OrchestrationMailboxTerminal } from './mailbox-owner'

const PANE = 'tab:11111111-1111-4111-8111-111111111111'

it('routes a Dispatch reply notification on a terminal that also coordinates a Run', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: 'term_worker',
      coordinatorPaneKey: PANE
    })
    const task = db.createTask({ spec: 'task', runId: run.id })
    const dispatch = createRootDispatch(db, task.id, 'term_worker', PANE)
    const owner = new OrchestrationMailboxOwner({
      getDb: () => db,
      getTerminal: () => null,
      getTerminalProcessIncarnation: () => null,
      onRoutedMessageTypes: () => {},
      onForeignMailboxRouted: () => {}
    })
    const terminal: OrchestrationMailboxTerminal = {
      ptyId: 'pty',
      handle: 'term_worker',
      paneKeys: [PANE],
      lastAgentStatus: 'idle',
      lastAgentStatusObservedLive: true
    }

    expect(owner.resolve(terminal, `dispatch:${dispatch.id}`)).toBe(`dispatch:${dispatch.id}`)
    expect(owner.resolve(terminal, 'dispatch:other')).toBeNull()
    expect(owner.resolve(terminal)).toBe(`run:${run.id}`)
    expect(owner.resolve(terminal, terminal.handle)).toBe(`run:${run.id}`)
  } finally {
    db.close()
  }
})
