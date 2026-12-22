import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  readWorkerResumeSession,
  recordWorkerResumeSession,
  recordWorkerResumeTitle
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'

describe('saved worker terminal name', () => {
  let db: OrchestrationDb
  const session = {
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'conversation-1' },
    paneKey: 'tab-1:leaf-1',
    processIncarnation: 'process-1',
    observedAt: 1
  } as const
  const capture = (title: string | null | undefined): void =>
    recordWorkerResumeSession(db, 'resource-1', session, title)
  const saved = (): string | null | undefined =>
    readWorkerResumeSession(db.getWorkerTerminalResource('resource-1'))?.title

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, pane_key)
         VALUES ('resource-1', 'ctx_1', 'ctx_1', 'term_1', 'tab-1:leaf-1')`
      )
      .run()
  })
  afterEach(() => db.close())

  it('keeps the last rename or reset through a capture that can no longer read the tab', () => {
    capture('Atlas')
    recordWorkerResumeTitle(db, 'tab-1', 'Beta')
    recordWorkerResumeTitle(db, 'tab', 'Other tab')
    capture(undefined)
    expect(saved()).toBe('Beta')

    recordWorkerResumeTitle(db, 'tab-1', null)
    capture(undefined)
    expect(saved()).toBeNull()
  })
})
