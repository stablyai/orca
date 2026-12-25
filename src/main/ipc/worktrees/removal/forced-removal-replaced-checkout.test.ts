import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Preflight from '../../../git/worktrees/removal/worktree-removal-preflight'
import type * as GitdirIdentity from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../workspaces/removal/registered-local-worktree-preflight'

const race = vi.hoisted(
  (): { submoduleCheck?: Promise<unknown>; replaceCheckout?: () => void } => ({})
)

vi.mock('../../../git/worktrees/removal/worktree-removal-preflight', async (importOriginal) => {
  const actual = await importOriginal<typeof Preflight>()
  return {
    ...actual,
    assertWorktreeCleanForRemoval: (
      ...args: Parameters<typeof actual.assertWorktreeCleanForRemoval>
    ) => {
      const check = actual.assertWorktreeCleanForRemoval(...args)
      race.submoduleCheck = check.catch(() => {})
      return check
    }
  }
})

vi.mock('../../../workspaces/removal/worktree-removal-gitdir-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof GitdirIdentity>()
  return {
    ...actual,
    captureAcceptedCheckoutGuard: async (
      ...args: Parameters<typeof actual.captureAcceptedCheckoutGuard>
    ) => {
      // Replace the checkout after any check already under way has read the old one.
      await setImmediate()
      await race.submoduleCheck
      race.replaceCheckout?.()
      return actual.captureAcceptedCheckoutGuard(...args)
    }
  }
})

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    'git',
    [
      '-c',
      'protocol.file.allow=always',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      ...args
    ],
    { cwd, stdio: 'pipe' }
  )
}

let scratch: string

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'orca-replaced-checkout-')))
})

afterEach(async () => {
  race.submoduleCheck = undefined
  race.replaceCheckout = undefined
  await removeTree(scratch)
})

it.skipIf(process.platform === 'win32')(
  'refuses a forced removal when the checkout is replaced by one with unpushed submodule commits',
  async () => {
    const [origin, repo, path] = ['origin', 'repo', 'feature'].map((name) => join(scratch, name))
    for (const name of ['origin', 'repo']) {
      git(scratch, 'init', '-q', '-b', 'main', name)
      git(join(scratch, name), 'commit', '-q', '--allow-empty', '-m', 'seed')
    }
    git(repo, 'submodule', 'add', '-q', origin, 'sub')
    git(repo, 'commit', '-qm', 'add submodule')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', path)
    const prelistedWorktrees = await listWorktreesStrict(repo)
    const registered = prelistedWorktrees.find((row) => row.path === path)!

    race.replaceCheckout = () => {
      race.replaceCheckout = undefined
      renameSync(path, join(scratch, 'old'))
      git(repo, 'worktree', 'prune')
      git(repo, 'worktree', 'add', '-q', path, 'feature')
      git(path, 'submodule', 'update', '-q', '--init')
      writeFileSync(join(path, 'sub', 'work.txt'), 'work')
      git(join(path, 'sub'), 'add', '.')
      git(join(path, 'sub'), 'commit', '-qm', 'unpushed')
    }

    await expect(
      prepareRegisteredLocalWorktreeRemoval({
        repo: { id: 'repo', path: repo, displayName: 'repo', badgeColor: '', addedAt: 0 },
        registeredWorktree: registered,
        force: true,
        localOptions: {},
        hasLocalOptions: false,
        linkedPaths: [],
        // A concurrent listing could run between the replacement's prune and add.
        prelistedWorktrees
      })
    ).rejects.toThrow(/submodule/i)
  }
)
