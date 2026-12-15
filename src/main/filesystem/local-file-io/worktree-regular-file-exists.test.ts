import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { worktreeRegularFileExists } from './worktree-regular-file-exists'

it('rejects a link into a sibling worktree even when both roots are authorized', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-edit-follow-'))
  try {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    await Promise.all([mkdir(a), mkdir(b)])
    await Promise.all([writeFile(join(a, 'demo.txt'), 'a'), writeFile(join(b, 'demo.txt'), 'b')])
    const link = join(a, 'linked')
    await symlink(b, link, process.platform === 'win32' ? 'junction' : 'dir')
    const exists = (path: string) => worktreeRegularFileExists(a, path, realpath)
    expect(await exists(join(a, 'demo.txt'))).toBe(true)
    expect(await exists(join(b, 'demo.txt'))).toBe(false)
    expect(await exists(join(link, 'demo.txt'))).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
