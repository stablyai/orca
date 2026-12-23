// Incident #52682: `orchestration inbox --limit 1000000` read, copied and serialized a 443 MB
// database's mail on the runtime's thread and stalled the window for 14 s.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationDb } from '../orchestration-db'
import { orchestrationReader } from '../reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../reader-worker/orchestration-reader-protocol'
import type { InboxReply } from './inbox-reply-read'

const harness = createOrchestrationRpcHarness()
let dir: string
let db: OrchestrationDb
let ctx: RpcContext
let mainMessageSql: string[]

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orca-inbox-reply-'))
  const filename = path.join(dir, 'orchestration.db')
  ;({ db, ctx } = harness.setup(true, null, filename))
  mainMessageSql = []
  const prepare = db.db.prepare.bind(db.db)
  vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
    if (/\bFROM messages\b/.test(sql)) {
      mainMessageSql.push(sql)
    }
    return prepare(sql)
  })
  // The thread boundary without the thread: the reader's own read-only connection.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: 1, path: filename, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleOrchestrationRead(request))
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  closeOrchestrationReader()
  harness.cleanup()
  rmSync(dir, { recursive: true, force: true })
})

function mail(count: number, body: string): void {
  db.db.exec('BEGIN')
  for (let index = 0; index < count; index += 1) {
    db.insertMessage({ from: 'term_a', to: 'term_b', subject: `mail ${index}`, body })
  }
  db.db.exec('COMMIT')
  mainMessageSql = []
}

async function inbox(params: { limit?: number; terminal?: string }): Promise<InboxReply> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.inbox answers this shape.
  return (await harness.call('orchestration.inbox', params, ctx)) as InboxReply
}

it('bounds every reply by rows and bytes, says when that cut it, and never queries mail on main', async () => {
  mail(1_001, 'short')
  const cut = await inbox({ limit: 1_000_000 })
  expect([cut.messages.length, cut.truncated]).toEqual([1_000, true])
  expect(cut.messages[0].subject).toBe('mail 1000')
  const asked = await inbox({ limit: 1_000 })
  expect([asked.messages.length, asked.truncated]).toEqual([1_000, false])

  // 1 MiB of UTF-8, not of characters.
  mail(20, '邮'.repeat(50_000))
  const wide = await inbox({ limit: 1_000_000, terminal: 'term_b' })
  expect([wide.messages.length, wide.truncated]).toEqual([6, true])
  expect(Buffer.byteLength(JSON.stringify(wide.messages))).toBeLessThan(1_048_576)

  mail(1, 'x'.repeat(2_000_000))
  const oversized = await inbox({ limit: 2 })
  expect([oversized.messages.length, oversized.truncated]).toEqual([1, true])
  expect(oversized.messages[0].body).toHaveLength(2_000_000)
  expect(mainMessageSql).toEqual([])
})
