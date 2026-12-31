import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { waitForIndexLockRelease } from './status-index-lock-wait'

const drive = vi.hoisted((): { fileReads: (() => void)[]; gitReads: (() => void)[] } => ({
  fileReads: [],
  gitReads: []
}))
const missing = (): Error => Object.assign(new Error('missing'), { code: 'ENOENT' })
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  readFile: async (path: string) => {
    if (path.startsWith(join('/mnt/hung'))) {
      await new Promise<void>((resolve) => drive.fileReads.push(resolve))
    }
    throw missing()
  },
  access: async () => {
    throw missing()
  }
}))
vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: async (_args: string[], options: { cwd: string }) => {
    if (options.cwd.startsWith('/mnt/hung')) {
      await new Promise<void>((resolve) => drive.gitReads.push(resolve))
      throw Object.assign(new Error('git was abandoned'), { code: null })
    }
    return { stdout: '.git', stderr: '' }
  }
}))

// Node has 4 threads for files: status of a project on a hung drive stopped every file read in Orca.
it('leaves file threads free when projects are on a hung drive, and still reads a healthy one', async () => {
  const hung = Array.from({ length: 6 }, (_, i) => waitForIndexLockRelease(`/mnt/hung-${i}`, {}))
  await waitForIndexLockRelease('/mnt/healthy', {})
  const { length: heldThreads } = drive.fileReads
  const { length: heldProcesses } = drive.gitReads

  const settled = Promise.allSettled(hung)
  drive.gitReads.forEach((end) => end())
  await vi.waitFor(async () => {
    drive.fileReads.splice(0).forEach((end) => end())
    await expect(Promise.race([settled, Promise.resolve(null)])).resolves.not.toBeNull()
  })
  const unanswered = (await settled).filter((result) => result.status === 'rejected')
  expect(heldThreads).toBeLessThanOrEqual(3)
  expect(heldThreads + heldProcesses).toBe(6)
  expect(unanswered).toHaveLength(heldProcesses)
})
