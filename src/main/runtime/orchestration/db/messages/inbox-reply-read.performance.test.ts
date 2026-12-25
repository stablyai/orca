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
import type { InboxReplyMessage, InboxReplyPage } from './inbox-reply-read'

const harness = createOrchestrationRpcHarness()
let dir: string
let db: OrchestrationDb
let ctx: RpcContext
let mainMessageSql: string[]
let pages: InboxReplyPage[]

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orca-inbox-reply-'))
  const filename = path.join(dir, 'orchestration.db')
  ;({ db, ctx } = harness.setup(true, null, filename))
  mainMessageSql = []
  pages = []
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
    if (request.read === 'inboxReply') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `inboxReply` with a page.
      pages.push(response.value as InboxReplyPage)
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

/** Oldest first; `subject` is the message's index. */
function mail(bodies: string[]): void {
  db.db.exec('BEGIN')
  for (const [index, body] of bodies.entries()) {
    db.messages.insertMessage({ from: 'term_a', to: 'term_b', subject: `${index}`, body })
  }
  db.db.exec('COMMIT')
  mainMessageSql = []
}

async function inboxSubjects(params: { terminal?: string; limit?: number }): Promise<number[]> {
  pages = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.inbox answers this shape.
  const reply = (await harness.call('orchestration.inbox', params, ctx)) as {
    messages: InboxReplyMessage[]
    count: number
  }
  expect(reply.count).toBe(reply.messages.length)
  return reply.messages.map((message) => Number(message.subject))
}

const newestFirst = (newest: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => newest - index)

it('reads every message --limit asks for in bounded pages, never querying mail on main', async () => {
  // Newest first: one body over a whole page, 400 cut by size, then 799 cut by row count.
  mail([
    ...Array<string>(799).fill('short'),
    ...Array<string>(400).fill('x'.repeat(4_000)),
    'x'.repeat(2_000_000)
  ])
  for (const scope of [{}, { terminal: 'term_b' }]) {
    for (const limit of [1_000_000, -1]) {
      expect(await inboxSubjects({ ...scope, limit })).toEqual(newestFirst(1_199, 1_200))
      expect(pages[0].messages).toHaveLength(1)
      expect(pages[1].messages.length).toBeLessThan(300)
      expect(Math.max(...pages.map((page) => page.messages.length))).toBe(500)
    }
    expect(await inboxSubjects({ ...scope, limit: 700 })).toEqual(newestFirst(1_199, 700))
    expect(await inboxSubjects({ ...scope, limit: 0 })).toEqual([])
  }
  expect(await inboxSubjects({})).toEqual(newestFirst(1_199, 20))
  expect(await inboxSubjects({ terminal: 'term_b' })).toEqual(newestFirst(1_199, 100))
  expect(mainMessageSql).toEqual([])
})
