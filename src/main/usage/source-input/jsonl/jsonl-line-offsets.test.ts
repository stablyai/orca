import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openJsonlFileReader, validateJsonlFileReader } from './jsonl-file-checkpoint'
import { visitJsonlLinesFromOffset } from './jsonl-line-offsets'

it('does not publish an unfinished line from an invalidated snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-jsonl-'))
  const path = join(dir, 'events.jsonl')
  try {
    await writeFile(path, 'x'.repeat(200_000))
    const reader = await openJsonlFileReader(path)
    try {
      await truncate(path, 130_000)
      const tails: string[] = []
      await visitJsonlLinesFromOffset(
        path,
        0,
        (line) => {
          tails.push(line)
        },
        reader
      )
      expect(await validateJsonlFileReader(reader)).toBe(false)
      expect(tails).toEqual([])
    } finally {
      await reader.handle.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
