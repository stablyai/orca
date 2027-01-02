import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { UsageCacheSnapshotWriter } from './usage-cache-snapshot-writer'

it('settles a superseded write only once the newer snapshot is saved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-usage-writer-'))
  try {
    const file = join(dir, 'usage.json')
    const writer = new UsageCacheSnapshotWriter('[test-usage]', () => file)
    const superseded = writer.write(() => 'old')
    void writer.write(() => 'new')
    await superseded
    expect(await readFile(file, 'utf8')).toBe('new')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
