import type * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { readHostFilesStamp, readWorktreePathsDiffStamp } from './worktree-diff-stamp'

const { lstat, stat, readFile } = vi.hoisted(() => ({
  lstat: vi.fn(),
  stat: vi.fn(),
  readFile: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
  lstat,
  stat,
  readFile
}))

const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
})

it('invalidates a file stamp after a same-size rewrite with a preserved mtime', async () => {
  const metadata = { mtimeMs: 1_000, size: 5, ino: 42 }
  stat
    .mockResolvedValueOnce({ ...metadata, ctimeMs: 2_000 })
    .mockResolvedValueOnce({ ...metadata, ctimeMs: 3_000 })

  const before = await readHostFilesStamp(['sample.txt'])
  const after = await readHostFilesStamp(['sample.txt'])

  expect(after?.value).not.toBe(before?.value)
  expect(after).toMatchObject({ newestTimestampMs: 3_000 })
})

it.each([
  ['docs/What is this?.md', 'docs\\What is this\uF03F.md'],
  ['docs/plain.md', 'docs\\plain.md'],
  ['docs\\sub\\What is this?.md', 'docs\\sub\\What is this\uF03F.md'],
  ['docs\\sub\\plain.md', 'docs\\sub\\plain.md']
])('stamps %s at the name the WSL share lists', async (gitPath, shareTail) => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const worktree = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`
  const onShare = `${worktree}\\${shareTail}`
  const notFound = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  let ctimeMs = 2_000
  readFile.mockImplementation(async (filePath: string) => {
    if (/[\\/]HEAD$/.test(filePath)) {
      return 'a'.repeat(40)
    }
    throw notFound()
  })
  stat.mockImplementation(async () => {
    throw notFound()
  })
  lstat.mockImplementation(async (filePath: string) => {
    if (filePath !== onShare) {
      throw notFound()
    }
    return { mtimeMs: 1_000, ctimeMs, size: 5, ino: 42 }
  })

  const before = await readWorktreePathsDiffStamp(worktree, [gitPath])
  ctimeMs = 3_000
  const after = await readWorktreePathsDiffStamp(worktree, [gitPath])

  expect(before).not.toBeNull()
  expect(after?.value).not.toBe(before?.value)
})
