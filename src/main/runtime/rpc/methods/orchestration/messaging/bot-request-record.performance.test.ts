// STA-34740 (#81506): ordinary reports paid a second SQL read to expand absent handover notices.
import { expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../shared/testing/operation-count.test-support'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { requestIdsOfMail } from './bot-request-record'

it('classifies a worker report in one read regardless of mailbox size', async () => {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const io = countIo()
  try {
    const runId = db.runs.createRun({
      objective: 'reports',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
    }).id
    io.spy('sql', db.db, 'prepare')
    await expectIoAtScale(
      (size) => {
        let id = ''
        for (let i = 0; i < size; i++) {
          id = db.messages.insertMessage({
            from: 'term_worker',
            to: 'orca_session_id:chat',
            subject: 'done',
            type: 'worker_done',
            runId
          }).id
        }
        return id
      },
      (id) => {
        expect(requestIdsOfMail(db, id)).toEqual([])
      },
      { n: 8, io, ceiling: { sql: 1, fs: 0, rpc: 0 } }
    )
  } finally {
    io.restore()
    db.close()
    vi.useRealTimers()
  }
})
