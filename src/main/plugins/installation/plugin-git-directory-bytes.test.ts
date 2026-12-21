import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { directoryBytes } from './plugin-git-directory-bytes'

describe('directoryBytes', () => {
  it('sums nested file sizes without following symlinks and ignores missing paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-dir-bytes-test-'))
    try {
      const nested = join(root, 'a', 'b')
      await mkdir(nested, { recursive: true })
      const fileA = join(root, 'one.bin')
      const fileB = join(nested, 'two.bin')
      await writeFile(fileA, 'hello')
      await writeFile(fileB, 'world!!')

      let expected = 5 + 7
      try {
        const link = join(root, 'broken-link')
        await symlink(join(root, 'does-not-exist'), link)
        expected += (await lstat(link)).size
      } catch {
        // Windows without Developer Mode / symlink privilege skips creating symlinks.
      }

      await expect(directoryBytes(root)).resolves.toBe(expected)
      await expect(directoryBytes(join(root, 'missing'))).resolves.toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
