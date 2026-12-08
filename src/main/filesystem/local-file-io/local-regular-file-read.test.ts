import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as asarTransparentFs from '../asar-transparent-fs'
import { LOCAL_READ_OPEN_FLAGS, openLocalRegularFile } from './local-regular-file-read'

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
