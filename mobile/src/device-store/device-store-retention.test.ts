import { expect, it } from 'vitest'
import { createFakeGenerationFileSystem } from '../mobile-web-shell/generations/generation-file-system-fake'
import { createRootIndex, recordIndexedFile } from './device-store-eviction'
import { deviceStoreRows, hostDirectoryUri, writeDeviceStoreRow } from './device-store-files'
import {
  finishStoreRetention,
  indexStoreRead,
  retainStoreRead,
  writeIndexedStoreRow
} from './device-store-retention'
import { encodeDeviceStoreValue } from './device-store-value-codec'

it('charges a legacy promotion against the last available block only after a complete census', async () => {
  const fs = createFakeGenerationFileSystem()
  const roots = { cache: fs.rootUri, draft: fs.rootUri + '/drafts' }
  const host = hostDirectoryUri(roots, 'draft', 'host')
  const rows = deviceStoreRows(roots, 'host', 'draft', [
    'draft:mcp-outcome:removed',
    'draft:mcp-outcome:a',
    'draft:mcp-outcome:b'
  ])
  const index = createRootIndex()
  index.exact = true
  recordIndexedFile(index, host + '/00/other.held', 1024 * 1024 - 4096, 0)
  const value = encodeDeviceStoreValue({ attemptId: '0e83ad66-7a0b-4f56-8190-446243de3897' })
  const read = { legacy: true, value, bytes: 96 }
  for (const row of rows) {
    await fs.writeBytes(row.legacyUri!, new Uint8Array(96))
    await retainStoreRead(fs, index, host, row, read)
    expect(await fs.fileExists(row.uri)).toBe(false)
  }
  const removed = rows.shift()!
  await writeIndexedStoreRow(fs, roots, index, removed, null, removed.legacyUri!)
  index.complete = true
  await finishStoreRetention(fs, index, (run) => run())
  expect(await fs.fileExists(removed.uri)).toBe(false)
  expect(await fs.fileExists(rows[0]!.uri)).toBe(true)
  expect(await fs.fileExists(rows[1]!.legacyUri!)).toBe(true)
  expect(index.total).toBe(1024 * 1024 + 4096)
})

it('preserves pending retention across refused conditional writes before and during the sweep', async () => {
  const fs = createFakeGenerationFileSystem()
  const roots = { cache: fs.rootUri, draft: fs.rootUri + '/drafts' }
  const host = hostDirectoryUri(roots, 'draft', 'host')
  const rows = deviceStoreRows(roots, 'host', 'draft', [
    'draft:mcp-outcome:keep',
    'draft:mcp-outcome:changed'
  ])
  const index = createRootIndex()
  const value = encodeDeviceStoreValue({ attemptId: '0e83ad66-7a0b-4f56-8190-446243de3897' })
  const read = { legacy: true, value, bytes: 96 }
  for (const row of rows) {
    await fs.writeBytes(row.legacyUri!, new Uint8Array(read.bytes))
    await retainStoreRead(fs, index, host, row, read)
    indexStoreRead(index, row, read)
  }
  index.exact = true
  index.complete = true
  await finishStoreRetention(fs, index, async (run) => {
    indexStoreRead(index, rows[0]!, read)
    indexStoreRead(index, rows[1]!, { ...read, value: 'invalid' })
    await run()
  })
  expect(await fs.fileExists(rows[0]!.uri)).toBe(true)
  expect(await fs.fileExists(rows[1]!.uri)).toBe(false)
})

it('replaces an unreadable legacy warning at the retained path without resurrecting it on deletion', async () => {
  const fs = createFakeGenerationFileSystem()
  const roots = { cache: fs.rootUri, draft: fs.rootUri + '/drafts' }
  const row = deviceStoreRows(roots, 'host', 'draft', ['draft:mcp-outcome:x'])[0]!
  await fs.writeBytes(row.legacyUri!, new Uint8Array([1]))
  const index = createRootIndex()
  const original = indexStoreRead(index, row, {
    value: 'damaged',
    bytes: 1,
    legacy: true
  })
  const replace = () => writeIndexedStoreRow(fs, roots, index, row, new Uint8Array([2]), original)
  expect(await replace()).toBe(false)
  index.complete = true
  index.exact = true
  expect(await replace()).toBe(true)
  expect(index.entries.has(row.legacyUri!)).toBe(false)
  expect(index.entries.has(row.uri)).toBe(true)
  expect(await fs.readBytes(row.uri)).toEqual(new Uint8Array([2]))
  await writeDeviceStoreRow(fs, row, null)
  expect(await fs.fileExists(row.uri)).toBe(false)
  expect(await fs.fileExists(row.legacyUri!)).toBe(false)
})
