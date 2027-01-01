import type * as FsPromises from 'node:fs/promises'
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FileWriteRefusedError } from '#shared/file-write/file-write-disk-precondition'
import {
  assertDestinationStillUnclaimed,
  inspectDownloadDestination,
  promoteDownloadedFile
} from './filesystem-download-promotion'

const linkOverride = vi.hoisted(() => ({ error: null as NodeJS.ErrnoException | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      if (linkOverride.error) {
        throw linkOverride.error
      }
      return actual.link(...args)
    }
  }
})

afterEach(() => {
  linkOverride.error = null
})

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

it.skipIf(process.platform === 'win32')(
  'refuses to overwrite an existing dangling symlink during inspection or promotion',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-download-dangling-'))
    try {
      const staged = join(root, 'staged.download')
      const destination = join(root, 'saved.txt')
      await writeFile(staged, 'downloaded bytes')
      await symlink(join(root, 'missing-target.txt'), destination)

      await expect(inspectDownloadDestination(destination)).rejects.toThrow('dangling symlink')
      await expect(assertDestinationStillUnclaimed(destination)).rejects.toThrow(
        'Destination file appeared'
      )
      await expect(promoteDownloadedFile(staged, destination, null)).rejects.toThrow(
        'Destination file appeared'
      )
      expect((await lstat(destination)).isSymbolicLink()).toBe(true)
      expect(await readlink(destination)).toBe(join(root, 'missing-target.txt'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'falls back to exclusive copy without overwriting a dangling symlink when hard links are unsupported',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-download-nolink-'))
    try {
      const staged = join(root, 'staged.download')
      const dangling = join(root, 'dangling.txt')
      const free = join(root, 'free.txt')
      await writeFile(staged, 'downloaded bytes')
      await symlink(join(root, 'missing-target.txt'), dangling)
      linkOverride.error = Object.assign(new Error('not supported'), { code: 'ENOTSUP' })

      await expect(promoteDownloadedFile(staged, dangling, null)).rejects.toThrow(
        'Destination file appeared'
      )
      expect((await lstat(dangling)).isSymbolicLink()).toBe(true)
      expect(await readlink(dangling)).toBe(join(root, 'missing-target.txt'))

      await promoteDownloadedFile(staged, free, null)
      expect(await readFile(free, 'utf8')).toBe('downloaded bytes')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
