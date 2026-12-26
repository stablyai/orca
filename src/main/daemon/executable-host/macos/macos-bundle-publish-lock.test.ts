import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withMacBundlePublishLock } from './macos-bundle-publish-lock'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-publish-lock-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

// Windows cannot rename a folder over an empty one, and this lock only runs on macOS.
it.skipIf(process.platform === 'win32')(
  'a slow owner that lost the lock can neither delete published files nor release the new owner',
  async () => {
    const lockDir = join(root, 'copy.lock')
    const published = join(root, 'copy')
    const never = new AbortController().signal
    const firstEntered = Promise.withResolvers<void>()
    const firstResumes = Promise.withResolvers<void>()
    const secondEntered = Promise.withResolvers<void>()
    const secondResumes = Promise.withResolvers<void>()

    const first = withMacBundlePublishLock(lockDir, never, async (discard) => {
      firstEntered.resolve()
      await firstResumes.promise
      await discard(published)
    })
    await firstEntered.promise
    const second = withMacBundlePublishLock(
      lockDir,
      never,
      async () => {
        await mkdir(published)
        secondEntered.resolve()
        await secondResumes.promise
      },
      50
    )
    await secondEntered.promise

    firstResumes.resolve()
    await expect(first).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(root)).toContain('copy')
    await expect(
      withMacBundlePublishLock(lockDir, AbortSignal.timeout(200), async () => 'entered')
    ).rejects.toThrow('Aborted while waiting')

    secondResumes.resolve()
    await second
    expect(await readdir(root)).toEqual(['copy'])
  }
)
