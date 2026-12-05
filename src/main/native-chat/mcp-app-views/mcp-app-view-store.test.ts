import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MCP_APP_VIEW_RECORDS_PER_SESSION,
  type McpAppViewRecord
} from '../../../shared/mcp-apps/mcp-app-view-record'
import { recordMcpAppViewCall, recordMcpAppViewResult } from './mcp-app-view-records'
import { createMcpAppViewStore, mcpAppViewStoreRootFor } from './mcp-app-view-store'
import { sweepMcpAppViewFolders } from './mcp-app-view-sweep'

const roots: string[] = []

async function newStore(): Promise<{
  root: string
  store: ReturnType<typeof createMcpAppViewStore>
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-mcp-app-views-'))
  roots.push(root)
  return { root, store: createMcpAppViewStore(root) }
}

function record(sessionId: string, callId: string): McpAppViewRecord {
  return {
    version: 1,
    sessionId,
    callId,
    server: 'fixture',
    tool: 'show',
    resourceUri: 'ui://fixture/view.html',
    input: null,
    result: null,
    savedAt: 1
  }
}

const marker = { server: 'fixture', tool: 'show', resourceUri: 'ui://fixture/view.html' }

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('MCP App view store', () => {
  it('keeps every record inside its root, whatever the chat or call id is', async () => {
    const { root, store } = await newStore()
    const ids = ['../../outside', 'C:\\Windows\\win.ini', '/etc/passwd', 'a/b/c', 'plain']
    for (const id of ids) {
      await store.update(id, id, () => record(id, id))
    }
    for (const id of ids) {
      expect((await store.read(id, id))?.callId).toBe(id)
    }
    const folders = await readdir(root)
    expect(folders).toHaveLength(ids.length)
    for (const folder of folders) {
      expect(folder).toMatch(/^[0-9a-f]{32}$/)
      const files = await readdir(path.join(root, folder))
      expect(files).toHaveLength(1)
      expect(files[0]).toMatch(/^[0-9a-f]{32}\.json$/)
    }
    // A record is read only under the ids it was written with.
    expect(await store.read('plain', 'a/b/c')).toBeNull()
  })

  it("writes a call's start and its result in the order they happened, and a result only once", async () => {
    const { store } = await newStore()
    const call = { sessionId: 'chat', callId: 'call-1', marker, input: { start: 3 } }
    recordMcpAppViewCall(call, store)
    recordMcpAppViewResult(
      { ...call, result: { content: [], structuredContent: { count: 3 } } },
      store
    )
    recordMcpAppViewResult(
      { ...call, result: { content: [], structuredContent: { count: 9 } } },
      store
    )
    expect(await store.read('chat', 'call-1')).toMatchObject({
      ...marker,
      input: { start: 3 },
      result: { content: [], structuredContent: { count: 3 } }
    })
  })

  it('keeps no result over the size limit, and says so', async () => {
    const { store } = await newStore()
    const call = { sessionId: 'chat', callId: 'big', marker, input: null }
    recordMcpAppViewResult(
      { ...call, result: { content: [{ type: 'text', text: 'x'.repeat(1024 * 1024 + 1) }] } },
      store
    )
    await store.update('chat', 'big', () => null)
    expect(await store.read('chat', 'big')).toMatchObject({ result: null, resultTooLarge: true })
  })

  it('drops the oldest record of a chat when a new one passes the limit', async () => {
    const { root, store } = await newStore()
    for (let index = 0; index < MCP_APP_VIEW_RECORDS_PER_SESSION; index++) {
      await store.update('chat', `call-${index}`, () => record('chat', `call-${index}`))
    }
    const [folder] = await readdir(root)
    const files = await readdir(path.join(root, folder!))
    expect(files).toHaveLength(MCP_APP_VIEW_RECORDS_PER_SESSION)
    // Make one record plainly the oldest: the write times of a fast loop tie.
    const old = new Date(1_000)
    await utimes(path.join(root, folder!, files[0]!), old, old)
    await store.update('chat', 'one-more', () => record('chat', 'one-more'))
    const after = await readdir(path.join(root, folder!))
    expect(after).toHaveLength(MCP_APP_VIEW_RECORDS_PER_SESSION)
    expect(after).not.toContain(files[0])
    expect((await store.read('chat', 'one-more'))?.callId).toBe('one-more')
  })

  it("removes a deleted chat's records and leaves the other chats'", async () => {
    const { store } = await newStore()
    await store.update('gone', 'call', () => record('gone', 'call'))
    await store.update('kept', 'call', () => record('kept', 'call'))
    await store.removeSession('gone')
    await store.removeSession('never-written')
    expect(await store.read('gone', 'call')).toBeNull()
    expect((await store.read('kept', 'call'))?.sessionId).toBe('kept')
  })

  it('sweeps the folder of a chat the host no longer holds, and nothing when the roster is unknown', async () => {
    const { root: stateDirectory } = await newStore()
    const store = createMcpAppViewStore(mcpAppViewStoreRootFor(stateDirectory))
    await store.update('gone', 'call', () => record('gone', 'call'))
    await store.update('kept', 'call', () => record('kept', 'call'))
    const sweep = (held: readonly string[] | null): Promise<number> =>
      sweepMcpAppViewFolders({
        stateDirectory,
        listHeldSessionIds: () => held,
        logger: { warn: () => undefined, error: () => undefined }
      })
    expect(await sweep(null)).toBe(0)
    expect((await store.read('gone', 'call'))?.sessionId).toBe('gone')
    expect(await sweep(['kept'])).toBe(1)
    expect(await store.read('gone', 'call')).toBeNull()
    expect((await store.read('kept', 'call'))?.sessionId).toBe('kept')
  })

  it('writes nothing for a chat once it is removed, even for an update asked for before', async () => {
    const { root, store } = await newStore()
    const late = store.update('gone', 'call', () => record('gone', 'call'))
    const removal = store.removeSession('gone')
    const later = store.update('gone', 'other', () => record('gone', 'other'))
    await Promise.all([late, removal, later])
    expect(await readdir(root)).toEqual([])
    expect(await store.read('gone', 'call')).toBeNull()
  })

  it('keeps a chat at its limit when several new calls arrive at once', async () => {
    const { root, store } = await newStore()
    for (let index = 0; index < MCP_APP_VIEW_RECORDS_PER_SESSION - 1; index++) {
      await store.update('chat', `call-${index}`, () => record('chat', `call-${index}`))
    }
    const results = await Promise.allSettled(
      ['a', 'b', 'c'].map((id) => store.update('chat', id, () => record('chat', id)))
    )
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true)
    const [folder] = await readdir(root)
    expect(await readdir(path.join(root, folder!))).toHaveLength(MCP_APP_VIEW_RECORDS_PER_SESSION)
  })
})
