import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyWslDriveUncWorktreeLinks,
  planWslDriveUncWorktreeLinks
} from './wsl-drive-unc-worktree-links'

const ENTRY = 'C:\\src\\app\\.git\\worktrees\\wt'

describe("D1c's WSL Git worktree links", () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
      dir = null
    }
  })

  it('plans /mnt/<x> links as drive links, and refuses only a worktree off the drive', async () => {
    const plan = await planWslDriveUncWorktreeLinks(
      {
        runWindowsGit: async () => '.git',
        readWorktreeRecords: async () => [
          { entry: ENTRY, link: '/mnt/c/src/wt/.git' },
          { entry: 'C:\\src\\app\\.git\\worktrees\\home', link: '/home/me/wt/.git' }
        ],
        checkFolder: async (path) =>
          path === 'C:\\src\\wt'
            ? { state: 'present', link: '/mnt/c/src/app/.git/worktrees/wt' }
            : { state: 'missing' }
      },
      'C:\\src\\app'
    )
    expect(plan.untranslatable).toEqual(['/home/me/wt'])
    expect(plan.links.map(({ kind, from, to }) => ({ kind, from, to }))).toEqual([
      { kind: 'record', from: '/mnt/c/src/wt/.git', to: 'C:/src/wt/.git' },
      {
        kind: 'worktree',
        from: '/mnt/c/src/app/.git/worktrees/wt',
        to: 'C:/src/app/.git/worktrees/wt'
      }
    ])
  })

  it('rewrites each link once, and leaves one that changed since the plan', async () => {
    dir = await mkdtemp(join(tmpdir(), 'd1c-links-'))
    const record = join(dir, 'gitdir')
    const worktree = join(dir, '.git')
    const changed = join(dir, 'changed')
    await writeFile(record, '/mnt/c/src/wt/.git\n')
    await writeFile(worktree, 'gitdir: /mnt/c/src/app/.git/worktrees/wt\n')
    await writeFile(changed, '/home/me/elsewhere/.git\n')
    const links = [
      { kind: 'record' as const, file: record, from: '/mnt/c/src/wt/.git', to: 'C:/src/wt/.git' },
      {
        kind: 'worktree' as const,
        file: worktree,
        from: '/mnt/c/src/app/.git/worktrees/wt',
        to: 'C:/src/app/.git/worktrees/wt'
      },
      { kind: 'record' as const, file: changed, from: '/mnt/c/x/.git', to: 'C:/x/.git' },
      { kind: 'record' as const, file: join(dir, 'gone'), from: '/mnt/c/y/.git', to: 'C:/y/.git' }
    ]
    await applyWslDriveUncWorktreeLinks(links)
    await applyWslDriveUncWorktreeLinks(links)
    expect(await readFile(record, 'utf8')).toBe('C:/src/wt/.git\n')
    expect(await readFile(worktree, 'utf8')).toBe('gitdir: C:/src/app/.git/worktrees/wt\n')
    expect(await readFile(changed, 'utf8')).toBe('/home/me/elsewhere/.git\n')
  })
})
