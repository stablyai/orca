import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAiWatchReader, NonCanaryItemError, parseAiWatchExport } from './lh-ai-watch'

const item = (id: string) => ({
  id,
  title: 'Invented canary ticket',
  phase: 'queued',
  updatedAt: '2026-12-20T10:00:00.000Z'
})

describe('LH AI Watch adapter', () => {
  it('rejects the whole export when any item is not an ET-99xx canary', () => {
    for (const id of ['ET-1234', 'ET-990', 'ET-99001', 'LH-9901', 'xET-9901']) {
      const raw = JSON.stringify({ items: [item('ET-9901'), item(id)] })
      expect(() => parseAiWatchExport(raw)).toThrow(NonCanaryItemError)
    }
    expect(() => parseAiWatchExport(JSON.stringify({ items: [{ title: 'no id' }] }))).toThrow(
      NonCanaryItemError
    )
  })

  it('reads canary items newest first from a temp file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ai-watch-'))
    const file = join(dir, 'watch.json')
    const newer = { ...item('ET-9902'), updatedAt: '2026-12-21T10:00:00.000Z' }
    await writeFile(file, JSON.stringify({ items: [item('ET-9901'), newer] }))
    const rows = await createAiWatchReader(file).tickets(10)
    expect(rows.map((row) => row.id)).toEqual(['ET-9902', 'ET-9901'])
  })
})
