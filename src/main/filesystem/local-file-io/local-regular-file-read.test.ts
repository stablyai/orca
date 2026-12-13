import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as asarTransparentFs from '../asar-transparent-fs'
import {
  LOCAL_READ_OPEN_FLAGS,
  openLocalRegularFile,
  readLocalFilePrefix
} from './local-regular-file-read'

// Electron's patched open would pin a *.asar open on Windows; vitest's fs is not patched, so pin the route.
vi.mock('../asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof asarTransparentFs>()
  return { ...actual, openWithoutArchiveLock: vi.fn(actual.openWithoutArchiveLock) }
})

let directory: string | undefined

afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
    directory = undefined
  }
})

it('opens files through the archive-lock-free open', async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-regular-file-read-'))
  const filePath = join(directory, 'app.asar')
  await writeFile(filePath, 'archive')

  const { handle, stats } = await openLocalRegularFile(filePath)
  await handle.close()

  expect(stats.size).toBe(7)
  expect(asarTransparentFs.openWithoutArchiveLock).toHaveBeenCalledWith(
    filePath,
    LOCAL_READ_OPEN_FLAGS
  )
})

it('fills the requested prefix across short reads and stops at the real EOF', async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-short-prefix-'))
  const filePath = join(directory, 'document.md')
  await writeFile(filePath, 'alpha\nbeta\ngamma\n')
  const handle = await open(filePath, 'r')
  const shortReads = {
    read: (buffer: Buffer, offset: number, length: number, position: number) =>
      handle.read(buffer, offset, Math.min(length, 3), position)
  }
  try {
    expect((await readLocalFilePrefix(shortReads, 11)).toString()).toBe('alpha\nbeta\n')
    expect((await readLocalFilePrefix(shortReads, 64)).toString()).toBe('alpha\nbeta\ngamma\n')
  } finally {
    await handle.close()
  }
})
