import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { collectMultiRepoWorkspaceStatus } from '../source-control/multi-repo-status-aggregator'
import { commitCompanionMember } from './project-worktree-companion-actions'
import type * as TaskFolderGit from './task-folder-git'
import { companionStore, git } from './project-worktree-companion.test-fixture'

// Runs right after Orca's `git add`, as another program staging at the same moment would.
const afterAdd = vi.hoisted((): { run: (() => Promise<void>) | null } => ({ run: null }))
vi.mock('./task-folder-git', async (importOriginal) => {
  const actual = await importOriginal<typeof TaskFolderGit>()
  return {
    ...actual,
    runTaskFolderGit: async (cwd: string, args: readonly string[]) => {
      const stdout = await actual.runTaskFolderGit(cwd, args)
      if (args[0] === 'add') {
        await afterAdd.run?.()
      }
      return stdout
    }
  }
})

const tempDirs: string[] = []

afterEach(async () => {
  afterAdd.run = null
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

// A member `web` with a committed `app.ts` and a submodule `lib`.
async function memberWithSubmodule(): Promise<{ root: string; lib: string }> {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-reviewed-sub-')))
  tempDirs.push(base)
  const lib = path.join(base, 'lib')
  const root = path.join(base, 'web')
  await fs.mkdir(lib)
  await fs.mkdir(root)
  git(lib, 'init', '-q', '-b', 'main')
  git(lib, 'commit', '--allow-empty', '-qm', 'lib')
  git(root, 'init', '-q', '-b', 'main')
  // Orca's own commit runs without the fixture's -c identity; CI runners have none globally.
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  await fs.writeFile(path.join(root, 'app.ts'), 'one\n')
  git(root, 'add', 'app.ts')
  git(root, 'submodule', 'add', '-q', lib, 'lib')
  git(root, 'commit', '-qm', 'init')
  return { root, lib: path.join(root, 'lib') }
}

// Reviews every listed change, as the panel selects them all by default, then commits.
async function commitAllListed(root: string) {
  const { repositories } = await collectMultiRepoWorkspaceStatus({ workspaceRoot: root })
  const repo = repositories.find((entry) => entry.rootPath === root) ?? repositories[0]!
  const selectedPaths = repo.changes.map((change) => change.path)
  return {
    selectedPaths,
    commit: () =>
      commitCompanionMember({
        store: companionStore(root),
        worktreeId: 'task-ws',
        memberRootPath: root,
        message: 'reviewed',
        expectedStatus: repo.statusToken,
        selectedPaths,
        stageAllIfIndexEmpty: true
      })
  }
}

it('commits the reviewed files of a member whose submodule only has untracked build output', async () => {
  const { root, lib } = await memberWithSubmodule()
  // Typical day: an edit in the member plus untracked build output inside its submodule.
  await fs.writeFile(path.join(root, 'app.ts'), 'two\n')
  await fs.writeFile(path.join(lib, 'build.log'), 'out\n')

  const review = await commitAllListed(root)
  expect(review.selectedPaths).toEqual(expect.arrayContaining(['app.ts', 'lib']))
  await review.commit()

  expect(git(root, 'show', 'HEAD:app.ts')).toBe('two\n')
  expect(git(root, 'status', '--porcelain', '--', 'app.ts')).toBe('')
})

it('still refuses when another program stages a file while Orca stages the review', async () => {
  const { root, lib } = await memberWithSubmodule()
  await fs.writeFile(path.join(root, 'app.ts'), 'two\n')
  await fs.writeFile(path.join(lib, 'build.log'), 'out\n')
  const review = await commitAllListed(root)
  afterAdd.run = async () => {
    await fs.writeFile(path.join(root, 'other.ts'), 'unreviewed\n')
    git(root, 'add', 'other.ts')
  }

  await expect(review.commit()).rejects.toThrow('The index changed')
  expect(git(root, 'log', '--format=%s')).toBe('init\n')
})

it('commits a submodule whose recorded commit moved, with untracked files inside it', async () => {
  const { root, lib } = await memberWithSubmodule()
  git(lib, 'commit', '--allow-empty', '-qm', 'lib moved')
  await fs.writeFile(path.join(lib, 'build.log'), 'out\n')
  const moved = git(lib, 'rev-parse', 'HEAD').trim()

  const review = await commitAllListed(root)
  expect(review.selectedPaths).toEqual(['lib'])
  await review.commit()

  expect(git(root, 'rev-parse', 'HEAD:lib').trim()).toBe(moved)
})

it('refuses a review whose only selection is an unmoved submodule, without committing', async () => {
  const { root, lib } = await memberWithSubmodule()
  await fs.writeFile(path.join(lib, 'build.log'), 'out\n')

  const review = await commitAllListed(root)
  expect(review.selectedPaths).toEqual(['lib'])

  await expect(review.commit()).rejects.toThrow('Nothing selected can be committed')
  expect(git(root, 'log', '--format=%s')).toBe('init\n')
})
