import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDiff } from '../git/source-control/diffs/file-diff'
import { readFolderAwareDiff, type FolderDiffCatalog } from './original-folder-diff'

it('allows a symlinked project root but refuses a redirected member checkout', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'orca-folder-diff-')))
  const root = join(base, 'project')
  const physicalRoot = join(base, 'on-disk')
  const checkout = join(physicalRoot, 'api')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  const owner = {
    id: 'folder',
    displayName: 'project',
    path: root,
    kind: 'folder' as const,
    addedAt: 1,
    badgeColor: ''
  }
  const catalog: FolderDiffCatalog = {
    getRepoForHost: () => undefined,
    getProjectHostSetups: () => [
      {
        ...owner,
        repoId: owner.id,
        projectId: 'p',
        hostId: 'local',
        setupMethod: 'legacy-repo',
        setupState: 'ready',
        createdAt: 1,
        updatedAt: 1
      }
    ],
    getProjects: () => [
      {
        ...owner,
        id: 'p',
        sourceRepoIds: [owner.id],
        createdAt: 1,
        updatedAt: 1,
        members: [
          {
            id: 'm',
            displayName: 'Backend',
            kind: 'git',
            sourcePath: checkout,
            sourceHostId: 'local'
          }
        ]
      }
    ]
  }
  const read = () =>
    readFolderAwareDiff(
      catalog,
      owner,
      {
        worktreePath: root,
        filePath: 'api/src/new name.txt',
        staged: true,
        gitOptions: {}
      },
      ({ worktreePath, filePath, oldPath }) =>
        getDiff(worktreePath, filePath, true, false, { oldPath })
    )
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.email=fixture@example.org', '-c', 'user.name=Fixture', ...args],
      { cwd: checkout, stdio: 'pipe' }
    )
  try {
    await mkdir(join(checkout, 'src'), { recursive: true })
    await symlink(physicalRoot, root, linkType)
    git('init')
    git('config', 'diff.renames', 'true')
    await writeFile(join(checkout, 'src', 'original.txt'), 'before')
    git('add', 'src/original.txt')
    git('commit', '--no-gpg-sign', '-m', 'base')
    git('mv', 'src/original.txt', 'src/new name.txt')
    expect(await read()).toMatchObject({ originalContent: 'before', modifiedContent: 'before' })
    const moved = join(base, 'elsewhere')
    await rename(checkout, moved)
    await symlink(moved, checkout, linkType)
    await expect(read()).rejects.toThrow(/no longer a Git checkout/)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
