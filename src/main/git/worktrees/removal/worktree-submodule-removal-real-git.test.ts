// Real Git: a clean submodule checkout is removed without force only when no submodule history is lost.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { SUBMODULE_REMOVAL_REFUSAL } from '../../../../shared/worktree/removal/removal'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../workspaces/removal/registered-local-worktree-preflight'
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

    it.each(['parent', 'submodule'])(
      'keeps a same-size edit missed by core.checkStat=minimal in the %s',
      async (target) => {
        const cwd = target === 'parent' ? worktree : lib
        const file = join(cwd, '.gitmodules')
        const edited = (await readFile(file, 'utf8')).replace('-origin', '-mirror')
        const past = new Date('2020-01-01T00:00:00Z')
        await utimes(file, past, past)
        git(['add', '.gitmodules'], cwd)
        git(['config', 'core.checkStat', 'minimal'], cwd)
        git(['config', 'core.trustctime', 'false'], cwd)

        const replacement = `${file}.next`
        await writeFile(replacement, edited)
        await utimes(replacement, past, past)
        await rename(replacement, file)
        expect(git(['status', '--porcelain'], cwd)).toBe('')

        await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(/submodules/)
        await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
          'working trees containing submodules cannot be moved or removed'
        )
        expect(await readFile(file, 'utf8')).toBe(edited)
      }
    )

    it('keeps edits hidden behind a submodule index flag when retrying removal', async () => {
      const file = join(lib, '.gitmodules')
      git(['update-index', '--assume-unchanged', '.gitmodules'], lib)
      await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()

      const edited = `${await readFile(file, 'utf8')}\n# local edit\n`
      await writeFile(file, edited)
      expect(git(['status', '--porcelain'], lib)).toBe('')
      await expect(assertWorktreeCleanForRemoval(worktree, true)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
      await expect(removeWorktree(repo, worktree, false)).rejects.toThrow(
        'working trees containing submodules cannot be moved or removed'
      )
      expect(await readFile(file, 'utf8')).toBe(edited)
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
  }
)

it.each(['vendor/parser', 'tools/parser'])(
  'refuses an unforced removal that would lose work in the ignored repository %s',
  async (path) => {
    const origin = join(scratch, 'parser-origin')
    await initRepo(origin)
    await writeFile(join(repo, '.git', 'info', 'exclude'), 'vendor/\ntools/\n')
    const parser = join(worktree, path)
    git(['clone', '-q', origin, parser], scratch)
    await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()

    git(['commit', '-q', '--allow-empty', '-m', 'local only'], parser)
    await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toMatchObject({
      stdout: `?? ${path}/`
    })
    git(['push', '-q', 'origin', 'HEAD:refs/heads/published'], parser)
    await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()

    await writeFile(join(parser, 'draft.txt'), 'draft')
    await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toMatchObject({
      stdout: `?? ${path}/`
    })
    await expect(assertWorktreeCleanForRemoval(worktree, true)).resolves.toBeUndefined()
  }
)

it('still removes a clean checkout with more ignored files than the check lists', async () => {
  await writeFile(join(repo, '.git', 'info', 'exclude'), '*.dat\nvendor/\n')
  await Promise.all(
    Array.from({ length: 5_001 }, (_, index) => writeFile(join(worktree, `${index}.dat`), ''))
  )
  await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()

  // Git lists the files first, and they must not hide the folder after them.
  const parser = join(worktree, 'vendor', 'parser')
  await initRepo(parser)
  await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toMatchObject({
    stdout: '?? vendor/parser/'
  })
})

it('refuses to lose unpushed commits kept in a separate Git directory inside the checkout', async () => {
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'vendor/\n')
  await mkdir(join(worktree, 'vendor'))
  const parser = join(worktree, 'vendor', 'parser')
  git(['init', '-q', `--separate-git-dir=${join(worktree, 'vendor', 'store')}`, parser], scratch)
  git(['commit', '-q', '--allow-empty', '-m', 'local only'], parser)
  await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toMatchObject({
    stdout: '?? vendor/parser/'
  })
})

it('refuses to lose submodule edits that a nested clone hides from its status', async () => {
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'vendor/\n')
  const clone = join(worktree, 'vendor', 'lib')
  git(['clone', '-q', '--recurse-submodules', join(scratch, 'lib-origin'), clone], scratch)
  git(['config', 'submodule.deep/nested.ignore', 'all'], clone)
  await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()
  await writeFile(join(clone, 'deep', 'nested', 'draft.txt'), 'draft')
  await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toMatchObject({
    stdout: '?? vendor/lib/'
  })
})
