// Real Git: a clean submodule checkout is removed without force only when no submodule history is lost.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { SUBMODULE_REMOVAL_REFUSAL } from '#shared/worktree/removal/removal'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../workspaces/removal/registered-local-worktree-preflight'
import { captureGitCheckpoint } from '../../../native-chat/checkpoints/git/git-checkpoint-capture'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'
import { removeWorktree } from './worktree-removal'
import { removeMissingWorktreeRegistration } from './missing-worktree-registration-removal'
import { removeWindowsCheckout } from './windows-worktree-removal'
import type * as FileSystem from '../../../filesystem/asar-transparent-fs'
import type * as SubmoduleRepositories from './worktree-submodule-repositories'

const locked = vi.hoisted(() => ({ folder: '', deletedFirst: '' }))
vi.mock('../../../filesystem/asar-transparent-fs', async (original) => {
  const real = await original<typeof FileSystem>()
  return {
    ...real,
    rm: async (path: string, options: object) => {
      if (locked.folder && path.endsWith(locked.folder)) {
        await real.rm(locked.deletedFirst, { recursive: true })
        throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'unlink', path })
      }
      await real.rm(path, options)
    }
  }
})

const scan = vi.hoisted(() => ({ onFinish: async () => {} }))
vi.mock('./worktree-submodule-repositories', async (original) => {
  const real = await original<typeof SubmoduleRepositories>()
  return {
    ...real,
    readWorktreeSubmodules: async (
      ...args: Parameters<typeof real.readWorktreeSubmodules>
    ): ReturnType<typeof real.readWorktreeSubmodules> => {
      const found = await real.readWorktreeSubmodules(...args)
      await scan.onFinish()
      return found
    }
  }
})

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
  scan.onFinish = async () => {}
  locked.folder = ''
  await removeTree(scratch)
})

function commitInLibAndRecordInParent(): string {
  git(['commit', '-q', '--allow-empty', '-m', 'local only'], lib)
  git(['commit', '-qam', 'bump lib'], worktree)
  return git(['rev-parse', 'HEAD'], lib)
}

const adminDir = (): string => join(repo, '.git', 'worktrees', 'feature')

const libStore = (): string => join(adminDir(), 'modules', 'third_party', 'lib')

const CHECKPOINT_REF = 'refs/orca/checkpoints/session/turn-1'

/** Captures the way a chat turn does and returns the submodule's own checkpoint commit. */
async function captureLibCheckpoint(ref = CHECKPOINT_REF): Promise<string> {
  await captureGitCheckpoint({ cwd: worktree }, ref)
  return git(['rev-parse', ref], lib)
}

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
    name: 'a checkpoint of an uncommitted submodule edit next to an unchanged one',
    arrange: async () => {
      const draft = join(lib, 'draft.txt')
      await writeFile(draft, 'only copy\n')
      const commit = await captureLibCheckpoint()
      await rm(draft)
      await captureLibCheckpoint('refs/orca/checkpoints/session/turn-2')
      const publish = (): void => void git(['update-ref', '-d', CHECKPOINT_REF], lib)
      return { commit, store: libStore(), publish }
    }
  },
  {
    name: 'an unpushed commit that only an unchanged checkpoint still reaches',
    arrange: async () => {
      git(['commit', '-q', '--allow-empty', '-m', 'detached only'], lib)
      const commit = git(['rev-parse', 'HEAD'], lib)
      await captureLibCheckpoint()
      git(['submodule', 'update', '-q'], worktree)
      git(['reflog', 'expire', '--expire=all', '--all'], lib)
      const publish = (): void =>
        void git(['push', '-q', 'origin', `${commit}:refs/heads/published`], lib)
      return { commit, store: libStore(), publish }
    }
  },
  {
    name: 'a checkpoint without a parent next to an unchanged one',
    arrange: async () => {
      await captureLibCheckpoint('refs/orca/checkpoints/session/turn-2')
      const commit = git(['commit-tree', 'HEAD^{tree}', '-m', 'no parent'], lib)
      git(['update-ref', CHECKPOINT_REF, commit], lib)
      const publish = (): void => void git(['update-ref', '-d', CHECKPOINT_REF], lib)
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

// Windows deletes a checkout itself, so no refusal from Git protects submodule work there.
it('native Windows removal keeps unpushed submodule work and removes the checkout once it is pushed', async () => {
  git(['checkout', '-q', '-b', 'local'], lib)
  const commit = commitInLibAndRecordInParent()
  await expect(removeWindowsCheckout(repo, worktree, false, {})).rejects.toThrow(
    SUBMODULE_REMOVAL_REFUSAL
  )
  expect(git(['--git-dir', libStore(), 'cat-file', '-t', commit], scratch)).toBe('commit')
  expect(existsSync(join(lib, '.git'))).toBe(true)

  git(['push', '-q', 'origin', 'local'], lib)
  const force = await removeWindowsCheckout(repo, worktree, false, {})
  await removeMissingWorktreeRegistration(repo, worktree, { force })
  expect(existsSync(worktree)).toBe(false)
  expect(existsSync(adminDir())).toBe(false)
}, 60_000)

// Real Git starts many processes here, which is slow on Windows runners.
it('native Windows removal keeps an edit made while the submodules were scanned', async () => {
  const file = join(worktree, '.gitmodules')
  scan.onFinish = () => writeFile(file, 'edited during the scan\n')
  await expect(removeWindowsCheckout(repo, worktree, false, {})).rejects.toThrow(
    'uncommitted or untracked changes'
  )
  expect(await readFile(file, 'utf8')).toBe('edited during the scan\n')
}, 60_000)

// Real Git starts many processes here, which is slow on Windows runners.
it.each([
  ['its files are', '.gitmodules'],
  ['all of it is', '']
])(
  'native Windows removal does not report a submodule as put back when %s missing',
  async (_, path) => {
    locked.folder = 'third_party'
    locked.deletedFirst = join(lib, path)
    await expect(removeWindowsCheckout(repo, worktree, false, {})).rejects.toThrow(
      /could not be deleted.*could not put all of them back/
    )
    expect(existsSync(join(worktree, '.gitmodules'))).toBe(true)
    expect(existsSync(join(lib, '.gitmodules'))).toBe(false)
  },
  60_000
)

// Each case builds three repositories and several submodule clones, and expects Git's own refusal, which Windows does not use.
describe.skipIf(process.platform === 'win32')(
  'removing a worktree with initialized submodules (real Git)',
  { timeout: 60_000 },
  () => {
    it('removes a clean checkout whose submodule history is all pushed', async () => {
      await expectRemoved()
    })

    it('removes a clean checkout whose chat checkpoints add nothing to pushed commits', async () => {
      const checkpoint = await captureLibCheckpoint()
      expect(git(['branch', '-r', '--contains', checkpoint], lib)).toBe('')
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

    it('keeps files in a submodule directory when no submodule was ever initialized', async () => {
      const fresh = join(scratch, 'fresh')
      git(['worktree', 'add', '-q', fresh, '-b', 'fresh'], repo)
      const folder = join(fresh, 'third_party', 'lib')
      await expect(assertWorktreeCleanForRemoval(fresh)).resolves.toBeUndefined()
      const file = join(folder, 'notes.txt')
      await writeFile(file, 'only copy\n')
      expect(git(['status', '--porcelain', '--ignored'], fresh)).toBe('')

      const refusal = 'third_party/lib/notes.txt'
      await expect(assertWorktreeCleanForRemoval(fresh)).rejects.toThrow(refusal)
      await expect(assertWorktreeCleanForRemoval(fresh, true)).rejects.toThrow(refusal)
      // Git itself deletes the file, so a write after the first check needs the last one.
      await expect(removeWorktree(repo, fresh, false)).rejects.toThrow(refusal)
      expect(await readFile(file, 'utf8')).toBe('only copy\n')

      await rm(file)
      await writeFile(join(folder, '.DS_Store'), '')
      await mkdir(join(folder, 'empty', 'deeper'), { recursive: true })
      await expect(assertWorktreeCleanForRemoval(fresh)).resolves.toBeUndefined()
      await removeWorktree(repo, fresh, false)
      expect(existsSync(fresh)).toBe(false)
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

    it('keeps a local edit inside an expanded Git ident', async () => {
      const path = 'deep/local settings.ini'
      const file = join(lib, path)
      await mkdir(join(libStore(), 'info'), { recursive: true })
      await writeFile(join(libStore(), 'info', 'attributes'), `"${path}" ident text eol=crlf\n`)
      await writeFile(file, '$Id$\n')
      git(['add', path], lib)
      commitInLibAndRecordInParent()
      git(['push', '-q', 'origin', 'HEAD:refs/heads/ident'], lib)
      await rm(file)
      git(['checkout', '--', path], lib)
      git(['update-index', '--skip-worktree', path], lib)
      await expect(assertWorktreeCleanForRemoval(worktree)).resolves.toBeUndefined()

      await writeFile(file, '$Id: this local note must survive removal now $\r\n')
      await expect(assertWorktreeCleanForRemoval(worktree)).rejects.toThrow(
        SUBMODULE_REMOVAL_REFUSAL
      )
    })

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
      await mkdir(join(libStore(), 'info'), { recursive: true })
      await writeFile(join(libStore(), 'info', 'attributes'), '.gitmodules filter=comments\n')
      git(['config', 'filter.comments.clean', 'git stripspace --strip-comments'], lib)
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
