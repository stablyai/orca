import { mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FileWriteRefusedError } from '#shared/file-write/file-write-disk-precondition'
import { inspectDownloadDestination, promoteDownloadedFile } from './filesystem-download-promotion'

it('keeps a replacement saved during a download even with the same size and mtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-download-replace-'))
  try {
    const destination = join(root, 'saved.txt')
    const staged = join(root, 'staged.download')
    const edited = join(root, 'edited.txt')
    const timestamp = new Date('2025-01-01T12:00:00Z')
    await writeFile(destination, 'draft1')
    await utimes(destination, timestamp, timestamp)
    const approved = await inspectDownloadDestination(destination)
    await writeFile(staged, 'download')
    await writeFile(edited, 'draft2')
    await utimes(edited, timestamp, timestamp)
    await rename(edited, destination)

    await expect(promoteDownloadedFile(staged, destination, approved)).rejects.toThrow(
      FileWriteRefusedError
    )
    expect(await readFile(destination, 'utf8')).toBe('draft2')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('lets only one download claim an initially absent destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-download-claim-'))
  try {
    const first = join(root, 'first.download')
    const second = join(root, 'second.download')
    const destination = join(root, 'saved.txt')
    await Promise.all([writeFile(first, 'first download'), writeFile(second, 'second download')])
    const results = await Promise.allSettled([
      promoteDownloadedFile(first, destination, null),
      promoteDownloadedFile(second, destination, null)
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    const remaining = (await readdir(root)).filter((name) => name.endsWith('.download'))
    expect(remaining).toHaveLength(1)
    expect(
      [
        await readFile(destination, 'utf8'),
        await readFile(join(root, remaining[0]!), 'utf8')
      ].sort()
    ).toEqual(['first download', 'second download'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
