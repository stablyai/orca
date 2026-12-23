// Real Git: a clean submodule checkout is removed without force only when no submodule history is lost.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { SUBMODULE_REMOVAL_REFUSAL } from '../../../../shared/worktree/removal/removal'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../ipc/worktrees/removal/registered-local-worktree-preflight'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'
import { removeWorktree } from './worktree-removal'

installRealWorkerThreadChildProcesses()

function git(args: string[], cwd: string): string {
  return execFileSync(
    'git',
    [
      '-c',
      'protocol.file.allow=always',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      ...args
    ],
    { cwd, stdio: 'pipe', encoding: 'utf8' }
  ).trim()
}

let scratch = ''
let repo = ''
let worktree = ''
let lib = ''
let nested = ''

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  git(['init', '-q'], path)
  git(['commit', '-q', '--allow-empty', '-m', 'seed'], path)
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-submodule-removal-')))
  repo = join(scratch, 'repo')
  worktree = join(scratch, 'feature')
  const libOrigin = join(scratch, 'lib-origin')
  const nestedOrigin = join(scratch, 'nested-origin')
  await initRepo(nestedOrigin)
  await initRepo(libOrigin)
  git(['submodule', 'add', '-q', nestedOrigin, 'deep/nested'], libOrigin)
  git(['commit', '-qm', 'add nested'], libOrigin)
  await initRepo(repo)
  // A slash-named submodule stores its repository at modules/third_party/lib.
  git(['submodule', 'add', '-q', libOrigin, 'third_party/lib'], repo)
  git(['commit', '-qm', 'add lib'], repo)
  git(['worktree', 'add', '-q', worktree, '-b', 'feature'], repo)
  git(['submodule', 'update', '-q', '--init', '--recursive'], worktree)
  lib = join(worktree, 'third_party', 'lib')
  nested = join(lib, 'deep', 'nested')
}, 60_000)

afterEach(async () => {
  await removeTree(scratch)
})

function commitInLibAndRecordInParent(): string {
  git(['commit', '-q', '--allow-empty', '-m', 'local only'], lib)
  git(['commit', '-qam', 'bump lib'], worktree)
  return git(['rev-parse', 'HEAD'], lib)
}

const adminDir = (): string => join(repo, '.git', 'worktrees', 'feature')

const libStore = (): string => join(adminDir(), 'modules', 'third_party', 'lib')

async function expectRemoved(): Promise<void> {
  await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()
  await removeWorktree(repo, worktree, false)
  expect(existsSync(worktree)).toBe(false)
  expect(existsSync(join(repo, '.git', 'worktrees', 'feature'))).toBe(false)
}

type UnpushedCase = {
  name: string
  // Returns the at-risk commit, the repository holding it, and how to publish it.
  arrange: () => Promise<{ commit: string; store: string; publish: () => void }>
}

const unpushedCases: UnpushedCase[] = [
  {
    name: 'a submodule branch commit',
    arrange: async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      const commit = commitInLibAndRecordInParent()
      return {
        commit,
        store: libStore(),
        publish: () => git(['push', '-q', 'origin', 'local'], lib)
      }
    }
  },
  {
    name: 'a detached submodule commit',
    arrange: async () => {
      const commit = commitInLibAndRecordInParent()
      const publish = (): void =>
        void git(['push', '-q', 'origin', 'HEAD:refs/heads/published'], lib)
      return { commit, store: libStore(), publish }
    }
  },
  {
    name: 'a detached submodule commit left only in the reflog by `submodule update`',
    arrange: async () => {
      git(['commit', '-q', '--allow-empty', '-m', 'detached only'], lib)
      const commit = git(['rev-parse', 'HEAD'], lib)
      git(['submodule', 'update', '-q'], worktree)
      const publish = (): void =>
        void git(['push', '-q', 'origin', `${commit}:refs/heads/published`], lib)
      return { commit, store: libStore(), publish }
    }
  },
  {
    name: 'a submodule stash',
    arrange: async () => {
      await writeFile(join(lib, 'wip.txt'), 'wip\n')
      git(['stash', 'push', '-q', '-u'], lib)
      const commit = git(['rev-parse', 'refs/stash'], lib)
      return { commit, store: libStore(), publish: () => git(['stash', 'drop', '-q'], lib) }
    }
  },
  {
    name: 'a submodule notes commit',
    arrange: async () => {
      git(['notes', 'add', '-m', 'note'], lib)
      const commit = git(['rev-parse', 'refs/notes/commits'], lib)
      // `git notes remove` advances refs/notes/commits to another local commit, so drop the ref.
      const publish = (): void => void git(['update-ref', '-d', 'refs/notes/commits'], lib)
      return { commit, store: libStore(), publish }
    }
  },
  {
    name: 'a branch in a deinitialized submodule repository',
    arrange: async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      const commit = commitInLibAndRecordInParent()
      git(['submodule', 'deinit', '-q', '--all'], worktree)
      const store = libStore()
      return {
        commit,
        store,
        publish: () => git(['--git-dir', store, 'push', '-q', 'origin', 'local'], scratch)
      }
    }
  },
  {
    name: 'a branch in a nested submodule repository',
    arrange: async () => {
      git(['checkout', '-q', '-b', 'side'], nested)
      git(['commit', '-q', '--allow-empty', '-m', 'nested only'], nested)
      const commit = git(['rev-parse', 'HEAD'], nested)
      git(['checkout', '-q', '-'], nested)
      const store = join(libStore(), 'modules', 'deep', 'nested')
      return { commit, store, publish: () => git(['push', '-q', 'origin', 'side'], nested) }
    }
  },
  {
    name: 'a branch in a submodule repository embedded in the checkout',
    arrange: async () => {
      // `submodule add` adopts an existing clone, leaving its repository inside the checkout.
      git(['checkout', '-q', '-b', 'embed'], lib)
      git(['clone', '-q', join(scratch, 'nested-origin'), 'embedded'], lib)
      git(['submodule', 'add', '-q', join(scratch, 'nested-origin'), 'embedded'], lib)
      git(['commit', '-qm', 'embed'], lib)
      git(['push', '-q', 'origin', 'embed'], lib)
      git(['commit', '-qam', 'bump lib'], worktree)
      const embedded = join(lib, 'embedded')
      git(['checkout', '-q', '-b', 'side'], embedded)
      git(['commit', '-q', '--allow-empty', '-m', 'embedded only'], embedded)
      const commit = git(['rev-parse', 'HEAD'], embedded)
      git(['checkout', '-q', '-'], embedded)
      const store = join(embedded, '.git')
      return { commit, store, publish: () => git(['push', '-q', 'origin', 'side'], embedded) }
    }
  }
]

// Each case builds three repositories and several submodule clones. Native Windows removal still refuses submodule checkouts.
describe.skipIf(process.platform === 'win32')(
  'removing a worktree with initialized submodules (real Git)',
  { timeout: 60_000 },
  () => {
    it('removes a clean checkout whose submodule history is all pushed', async () => {
      await expectRemoved()
    })

    it.each(unpushedCases)('keeps $name until it is pushed', async ({ arrange }) => {
      const { commit, store, publish } = await arrange()

      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(git(['--git-dir', store, 'cat-file', '-t', commit], scratch)).toBe('commit')

      publish()
      await expectRemoved()
    })

    it('removes a checkout whose submodule fetched an upstream tag on a deleted branch', async () => {
      const libOrigin = join(scratch, 'lib-origin')
      git(['checkout', '-q', '-b', 'gone'], libOrigin)
      git(['commit', '-q', '--allow-empty', '-m', 'tagged only'], libOrigin)
      git(['tag', 'v-gone'], libOrigin)
      git(['checkout', '-q', '-'], libOrigin)
      git(['branch', '-q', '-D', 'gone'], libOrigin)
      git(['fetch', '-q', '--tags', 'origin'], lib)
      expect(git(['rev-list', '--max-count=1', '--tags', '--not', '--remotes'], lib)).not.toBe('')

      await expectRemoved()
    })

    it('removes a checkout whose submodule upstream was force-pushed and pulled', async () => {
      const libOrigin = join(scratch, 'lib-origin')
      const kept = git(['rev-parse', 'HEAD'], libOrigin)
      git(['commit', '-q', '--allow-empty', '-m', 'force-pushed away'], libOrigin)
      git(['fetch', '-q', 'origin'], lib)
      git(['reset', '-q', '--hard', kept], libOrigin)
      git(['commit', '-q', '--allow-empty', '-m', 'rewritten'], libOrigin)
      const repoLib = join(repo, 'third_party', 'lib')
      git(['fetch', '-q', 'origin'], repoLib)
      git(['checkout', '-q', git(['rev-parse', 'HEAD'], libOrigin)], repoLib)
      git(['commit', '-qam', 'bump lib'], repo)
      git(
        ['pull', '-q', '--recurse-submodules', '.', git(['branch', '--show-current'], repo)],
        worktree
      )
      git(['submodule', 'update', '-q', '--recursive'], worktree)
      // Only the remote-tracking reflog still holds the force-pushed-away commit.
      expect(git(['rev-list', '--max-count=1', '--reflog', '--not', '--remotes'], lib)).not.toBe('')

      await expectRemoved()
    })

    it('keeps an ignored file inside a submodule checkout', async () => {
      await mkdir(join(libStore(), 'info'), { recursive: true })
      await writeFile(join(libStore(), 'info', 'exclude'), '.env\n')
      const file = join(lib, '.env')
      await writeFile(file, 'SECRET=1\n')

      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(existsSync(file)).toBe(true)
    })

    it('keeps a submodule repository Git no longer recognizes', async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      commitInLibAndRecordInParent()
      git(['submodule', 'deinit', '-q', '--all'], worktree)
      await rm(join(libStore(), 'HEAD'))

      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(existsSync(join(libStore(), 'refs', 'heads', 'local'))).toBe(true)
    })

    it('keeps files inside an uninitialized submodule directory', async () => {
      git(['submodule', 'add', '-q', join(scratch, 'nested-origin'), 's1'], worktree)
      git(['commit', '-qm', 'add s1'], worktree)
      git(['submodule', 'deinit', '-q', 's1'], worktree)
      const file = join(worktree, 's1', 'notes.txt')
      await writeFile(file, 'notes\n')

      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(existsSync(file)).toBe(true)
    })

    it('keeps uncommitted submodule edits made after the pre-teardown check', async () => {
      await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()
      await writeFile(join(nested, 'late.txt'), 'late\n')

      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(existsSync(join(nested, 'late.txt'))).toBe(true)
    })

    it.each([
      {
        name: "a nested edit hidden by its parent's committed ignore setting",
        arrange: () => {
          git(['config', '-f', '.gitmodules', 'submodule.deep/nested.ignore', 'all'], lib)
          git(['commit', '-qam', 'ignore nested'], lib)
          git(['push', '-q', 'origin', 'HEAD:refs/heads/ignore-nested'], lib)
          git(['commit', '-qam', 'bump lib'], worktree)
          return join(nested, 'new.txt')
        }
      },
      {
        name: "an untracked file hidden by the submodule's showUntrackedFiles setting",
        arrange: () => {
          git(['config', 'status.showUntrackedFiles', 'no'], lib)
          return join(lib, 'new.txt')
        }
      }
    ])('keeps $name', async ({ arrange }) => {
      const file = arrange()
      await writeFile(file, 'wip\n')

      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(existsSync(file)).toBe(true)
    })

    async function prepareDeletion(force: boolean) {
      const registeredWorktree = (await listWorktreesStrict(repo)).find(
        (row) => !row.isMainWorktree
      )
      assert(registeredWorktree)
      const prepared = await prepareRegisteredLocalWorktreeRemoval({
        repo: { id: 'repo', path: repo, displayName: 'Repo', badgeColor: '', addedAt: 0 },
        registeredWorktree,
        force,
        localOptions: {},
        hasLocalOptions: false,
        linkedPaths: []
      })
      assert(prepared)
      return prepared
    }

    it('preserves the submodule store if the checkout disappears after preflight', async () => {
      const prepared = await prepareDeletion(false)
      const commit = commitInLibAndRecordInParent()
      await removeTree(worktree)
      await expect(prepared.verifyBeforeDelete()).rejects.toThrow(SUBMODULE_REMOVAL_REFUSAL)
      expect(
        git(['--git-dir', libStore(), '--work-tree', scratch, 'cat-file', '-t', commit], scratch)
      ).toBe('commit')
    })

    it('preserves a nested edit made after confirming deletion but before the delete slot', async () => {
      const prepared = await prepareDeletion(true)
      const draft = join(nested, 'draft.md')
      await writeFile(draft, 'last edit\n')
      await expect(
        removeWorktree(repo, worktree, true, {
          ...prepared.guard.markerOptions,
          beforeCheckoutDelete: prepared.verifyBeforeDelete
        })
      ).rejects.toThrow(SUBMODULE_REMOVAL_REFUSAL)
      expect(await readFile(draft, 'utf8')).toBe('last edit\n')
    })

    it('refuses a forced preflight without waiver when a clean parent has an unpushed submodule commit', async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      const commit = commitInLibAndRecordInParent()

      await expect(assertWorktreeCleanForRemoval(worktree, true)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      expect(git(['--git-dir', libStore(), 'cat-file', '-t', commit], scratch)).toBe('commit')
    })

    it('refuses a forced preflight without waiver when a dirty parent has an unpushed submodule commit', async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      const commit = commitInLibAndRecordInParent()
      await writeFile(join(worktree, 'dirty.txt'), 'dirty\n')

      await expect(assertWorktreeCleanForRemoval(worktree, true)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      expect(git(['--git-dir', libStore(), 'cat-file', '-t', commit], scratch)).toBe('commit')
    })

    it('allows a forced preflight without waiver when the parent is dirty and submodules are clean and pushed', async () => {
      await writeFile(join(worktree, 'dirty.txt'), 'dirty\n')

      await expect(assertWorktreeCleanForRemoval(worktree, true)).resolves.toBeUndefined()
    })

    it('allows a forced preflight with discardSubmoduleWork even when a submodule has unpushed work', async () => {
      git(['checkout', '-q', '-b', 'local'], lib)
      commitInLibAndRecordInParent()
      await writeFile(join(worktree, 'dirty.txt'), 'dirty\n')

      await expect(
        assertWorktreeCleanForRemoval(worktree, true, { discardSubmoduleWork: true })
      ).resolves.toBeUndefined()
    })

    it('allows a forced preflight with explicit adminDir when the parent is dirty and submodules are clean and pushed', async () => {
      await writeFile(join(worktree, 'dirty.txt'), 'dirty\n')

      await expect(
        assertWorktreeCleanForRemoval(worktree, true, {}, adminDir())
      ).resolves.toBeUndefined()
    })

    it('refuses a forced preflight with explicit adminDir when a clean parent has an unpushed nested submodule commit', async () => {
      git(['checkout', '-q', '-b', 'nested-local'], nested)
      git(['commit', '-q', '--allow-empty', '-m', 'nested only'], nested)
      const commit = git(['rev-parse', 'HEAD'], nested)
      git(['checkout', '-q', '-'], nested)

      await expect(assertWorktreeCleanForRemoval(worktree, true, {}, adminDir())).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      expect(
        git(
          ['--git-dir', join(libStore(), 'modules', 'deep', 'nested'), 'cat-file', '-t', commit],
          scratch
        )
      ).toBe('commit')
    })

    it('refuses a forced preflight with explicit adminDir when a clean parent has an untracked file in a nested submodule', async () => {
      const file = join(nested, 'wip.txt')
      await writeFile(file, 'wip\n')

      await expect(assertWorktreeCleanForRemoval(worktree, true, {}, adminDir())).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      expect(existsSync(file)).toBe(true)
    })

    it('propagates ENOENT instead of a submodule refusal when a forced worktree admin dir is missing', async () => {
      const plainRepo = join(scratch, 'plain-repo')
      const orphanWorktree = join(scratch, 'orphan-feature')
      await initRepo(plainRepo)
      git(['worktree', 'add', '-q', orphanWorktree, '-b', 'orphan-feature'], plainRepo)
      await rm(join(plainRepo, '.git', 'worktrees', 'orphan-feature'), {
        recursive: true,
        force: true
      })

      const caught = await assertWorktreeCleanForRemoval(orphanWorktree, true).catch(
        (error: unknown) => error
      )
      expect(caught).toBeInstanceOf(Error)
      if (caught instanceof Error) {
        expect(caught.message).not.toContain(SUBMODULE_REMOVAL_REFUSAL)
        expect('code' in caught ? caught.code : undefined).toBe('ENOENT')
      }
    })
  }
)
