import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { formatOrcaSessionAddress as address } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../db/orchestration-db'
import { readChatParents } from './chat-delegations'

const A = testOrcaSessionId('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const B = testOrcaSessionId('3c4d5e6f-7a8b-4c9d-aebf-2a3b4c5d6e7f')
const C = testOrcaSessionId('4d5e6f7a-8b9c-4dae-bfca-3b4c5d6e7f8a')
const WORKER = 'tab-worker:7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918'

let root: string
let db: OrchestrationDb
const open = () => new OrchestrationDb(join(root, 'orchestration.db'))
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-chat-delegations-'))
  db = open()
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

const parents = (...ids: string[]) =>
  Object.fromEntries(Object.entries(readChatParents(db, ids)).map(([id, { id: by }]) => [id, by]))
const mail = (from: typeof A, to: typeof A, type: 'handoff' | 'question', byBot = true) =>
  db.insertMessage({
    from: address(from),
    to: address(to),
    subject: 'Work',
    type,
    ...(byBot && { orcaAuthored: 'bot-request' as const })
  })

it('keeps a worker below its chain after its Dispatch is deleted and Orca restarts', () => {
  mail(A, B, 'handoff')
  const { id } = db.createDispatchContext({
    taskId: db.createTask({ runId: 'run_legacy_local', spec: 'Scan' }).id,
    assigneeHandle: 'term_worker',
    assigneePaneKey: WORKER,
    creator: { kind: 'session', orcaSessionId: B },
    maxDepth: 10
  })
  db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(id)
  db.close()
  db = open()
  expect(parents(A, B, WORKER)).toEqual({ [B]: A, [WORKER]: B })
  expect(parents(A, WORKER)).toEqual({ [WORKER]: A })
})

it('follows the last delegation, and never puts a chat below its own descendant', () => {
  mail(A, C, 'handoff')
  mail(B, C, 'question')
  expect(parents(A, B, C)).toEqual({ [C]: B })
  mail(A, B, 'handoff')
  mail(C, A, 'handoff')
  mail(C, B, 'question', false)
  expect(parents(A, B, C)).toEqual({ [B]: A, [C]: B })
})
