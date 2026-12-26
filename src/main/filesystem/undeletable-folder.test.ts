import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as transparentFs from './asar-transparent-fs'
import { assertCheckoutDeletable } from './undeletable-folder'

vi.mock('./asar-transparent-fs', { spy: true })

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'assertCheckoutDeletable',
  () => {
    let parent: string
    let checkout: string
    beforeEach(async () => {
      parent = await mkdtemp(join(tmpdir(), 'orca-undeletable-'))
      checkout = join(parent, 'checkout')
      await mkdir(join(checkout, 'folder'), { recursive: true })
    })
    afterEach(async () => {
      vi.mocked(transparentFs.lstat).mockReset()
      vi.mocked(transparentFs.readdirWithFileTypes).mockReset()
      await rm(parent, { recursive: true, force: true })
    })

    it('checks a folder with more subfolders than one call takes as arguments', async () => {
      const [folder] = await transparentFs.readdirWithFileTypes(checkout)
      vi.mocked(transparentFs.readdirWithFileTypes)
        .mockResolvedValueOnce(Array.from({ length: 200_000 }, () => folder))
        // The first unreadable subfolder ends the check, so the test does not walk all of them.
        .mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      await expect(assertCheckoutDeletable(checkout)).rejects.toThrow(/permission|denied|delete/i)
    })

    it('refuses the delete when the checkout itself cannot be read', async () => {
      const failure = Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' })
      vi.mocked(transparentFs.lstat).mockRejectedValue(failure)
      await expect(assertCheckoutDeletable(checkout)).rejects.toBe(failure)
    })

    it('refuses the delete when an entry of a sticky folder cannot be read', async () => {
      const usual = await transparentFs.lstat(parent)
      const sticky = await transparentFs.lstat(checkout)
      sticky.mode |= 0o1000
      sticky.uid += 1
      const failure = Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' })
      vi.mocked(transparentFs.lstat).mockImplementation(async (path) => {
        if (path === join(checkout, 'folder')) {
          throw failure
        }
        return path === checkout ? sticky : usual
      })
      await expect(assertCheckoutDeletable(checkout)).rejects.toBe(failure)
    })
  }
)
