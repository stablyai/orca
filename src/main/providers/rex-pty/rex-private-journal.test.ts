import { describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RexPrivateJournal } from './rex-private-journal'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, open: vi.fn(actual.open) }
})

describe.skipIf(process.platform === 'win32')('Rex journal ancestor durability', () => {
  it('does not acknowledge a record if an existing ancestor cannot be synced', async () => {
    const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'rex-journal-sync-')))
    const directory = join(base, 'profile', 'new', 'records')
    const open = vi.mocked(fs.open)
    const originalOpen = open.getMockImplementation()
    if (!originalOpen) {
      throw new Error('Missing real file-open implementation')
    }
    try {
      // Model a concurrent publisher that created the tree but did not sync its ancestors.
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      open.mockImplementation(async (...args) => {
        const handle = await originalOpen(...args)
        if (args[0] === base) {
          vi.spyOn(handle, 'sync').mockRejectedValueOnce(new Error('ancestor sync failed'))
        }
        return handle
      })
      const journal = new RexPrivateJournal(directory)
      await expect(journal.publish('test.json', { value: 1 })).rejects.toThrow(
        'ancestor sync failed'
      )
      expect(await journal.listNames()).toEqual([])
      open.mockImplementation(originalOpen)
      expect(await journal.publish('test.json', { value: 1 })).toBe(true)
      expect(await journal.read('test.json', (value) => value)).toEqual({ value: 1 })
    } finally {
      open.mockImplementation(originalOpen)
      await fs.rm(base, { recursive: true, force: true })
    }
  })
})
