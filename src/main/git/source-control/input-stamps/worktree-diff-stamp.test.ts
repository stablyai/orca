import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHeadAndIndexStampForGitDir } from './worktree-diff-stamp'

describe('readHeadAndIndexStampForGitDir symref chains', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('follows chained symbolic refs so commits on the target branch invalidate the stamp', async () => {
    const gitDir = await mkdtemp(join(tmpdir(), 'orca-diff-stamp-'))
    dirs.push(gitDir)
    await mkdir(join(gitDir, 'refs', 'heads'), { recursive: true })
    await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/alias\n')
    await writeFile(join(gitDir, 'refs', 'heads', 'alias'), 'ref: refs/heads/main\n')
    await writeFile(join(gitDir, 'refs', 'heads', 'main'), `${'a'.repeat(40)}\n`)

    const before = await readHeadAndIndexStampForGitDir(gitDir)
    expect(before).not.toBeNull()

    await writeFile(join(gitDir, 'refs', 'heads', 'main'), `${'b'.repeat(40)}\n`)
    const after = await readHeadAndIndexStampForGitDir(gitDir)
    expect(after).not.toBeNull()
    expect(after?.value).not.toBe(before?.value)
  })

  it('returns null fail-closed on a symbolic-ref cycle', async () => {
    const gitDir = await mkdtemp(join(tmpdir(), 'orca-diff-stamp-cycle-'))
    dirs.push(gitDir)
    await mkdir(join(gitDir, 'refs', 'heads'), { recursive: true })
    await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/a\n')
    await writeFile(join(gitDir, 'refs', 'heads', 'a'), 'ref: refs/heads/b\n')
    await writeFile(join(gitDir, 'refs', 'heads', 'b'), 'ref: refs/heads/a\n')

    expect(await readHeadAndIndexStampForGitDir(gitDir)).toBeNull()
  })
})
