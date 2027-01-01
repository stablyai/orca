import { execFileSync } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _waitForCheckoutIdLearningForTests } from '../../git/worktrees/catalog/checkout-id'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { assertNestedWorktreeRemovalApproval } from './nested-worktree-removal-plan'
import { assertShownCheckout } from './shown-checkout'

const fsCounts = vi.hoisted(() => ({ reads: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  return {
    ...real,
    readFile: (...args: Parameters<typeof real.readFile>) => {
      fsCounts.reads += 1
      return real.readFile(...args)
    },
    stat: (...args: Parameters<typeof real.stat>) => {
      fsCounts.reads += 1
      return real.stat(...args)
    },
    readdir: (...args: Parameters<typeof real.readdir>) => {
      fsCounts.reads += 1
      return real.readdir(...args)
    }
  }
})

let root: string
let repo: string
let worktree: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd
  })
const listed = async (path = worktree) => {
  const suffix = path.split(/[\\/]/).at(-1)!
  return (await listWorktreesStrict(repo)).find((row) => row.path.endsWith(`/${suffix}`))!
}
const readd = () => {
  git(repo, 'worktree', 'remove', '--force', worktree)
  git(repo, 'worktree', 'add', '-q', worktree, 'one')
}
const check = (shown: string | null | undefined, path = worktree, refresh = vi.fn()) =>
  assertShownCheckout(repo, path, shown, {}, refresh)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-shown-')))
  repo = join(root, 'repo')
  worktree = join(root, 'wt')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'start')
  git(repo, 'worktree', 'add', '-q', '-b', 'one', worktree)
})
afterEach(async () => {
  await _waitForCheckoutIdLearningForTests(repo)
  rmSync(root, { recursive: true, force: true })
})

it('keeps the shown worktree deletable through work, a rebuilt .git, a repair and a move', async () => {
  const shown = (await listed()).checkoutId
  expect(shown).toBeTruthy()
  await _waitForCheckoutIdLearningForTests(repo)
  writeFileSync(join(worktree, 'note'), 'x')
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-q', '-m', 'work')
  git(worktree, 'checkout', '-q', '-b', 'two')
  rmSync(join(worktree, '.git'))
  git(repo, 'worktree', 'repair')
  await expect(check(shown, worktree)).resolves.toBeUndefined()
  const moved = join(root, 'moved')
  git(repo, 'worktree', 'move', worktree, moved)
  const movedShown = (await listed(moved)).checkoutId
  await _waitForCheckoutIdLearningForTests(repo)
  await expect(check(movedShown, moved)).resolves.toBeUndefined()
})

it('refuses a worktree re-added at the same path and branch, then accepts it once shown', async () => {
  const shown = (await listed()).checkoutId
  await _waitForCheckoutIdLearningForTests(repo)
  readd()
  const refresh = vi.fn()
  await expect(check(shown, worktree, refresh)).rejects.toThrow('Orca left it in place')
  expect(refresh).toHaveBeenCalledOnce()
  await _waitForCheckoutIdLearningForTests(repo)
  const renewed = (await listed()).checkoutId
  expect(renewed).not.toBe(shown)
  await expect(check(renewed)).resolves.toBeUndefined()
})

it('checks nothing when the list had no id or an older client sends none', async () => {
  await expect(check(null)).resolves.toBeUndefined()
  await expect(check(undefined)).resolves.toBeUndefined()
})

it('refuses a reviewed nested plan whose worktree was re-added at the same commit', async () => {
  const plan = [await listed()]
  await _waitForCheckoutIdLearningForTests(repo)
  expect(() => assertNestedWorktreeRemovalApproval(plan, plan)).not.toThrow()
  git(repo, 'worktree', 'remove', '--force', worktree)
  await listWorktreesStrict(repo)
  git(repo, 'worktree', 'add', '-q', worktree, 'one')
  const now = [await listed()]
  expect(() => assertNestedWorktreeRemovalApproval(now, plan)).toThrow('Review the worktrees again')
})

it('keeps an existing worktree moved into the freed path', async () => {
  const other = join(root, 'other')
  git(repo, 'worktree', 'add', '-q', '-b', 'other', other)
  const shown = (await listed()).checkoutId
  await _waitForCheckoutIdLearningForTests(repo)
  await expect(check('previous-process:1')).resolves.toBeUndefined()
  git(repo, 'worktree', 'remove', '--force', worktree)
  git(repo, 'worktree', 'move', other, worktree)
  const refresh = vi.fn()
  await expect(check(shown, worktree, refresh)).rejects.toThrow('Orca left it in place')
  expect(refresh).toHaveBeenCalledOnce()
  await _waitForCheckoutIdLearningForTests(repo)
  await expect(check((await listed()).checkoutId)).resolves.toBeUndefined()
  git(repo, 'worktree', 'move', worktree, other)
  await listWorktreesStrict(repo)
  git(repo, 'worktree', 'move', other, worktree)
  await listed()
  await _waitForCheckoutIdLearningForTests(repo)
  await expect(check('previous-process:1')).rejects.toThrow('Orca left it in place')
})

it('makes no file read per worktree while listing', async () => {
  for (let i = 0; i < 6; i += 1) {
    git(repo, 'worktree', 'add', '-q', '-b', `wt-${i}`, join(root, `wt-${i}`))
  }
  const first = await listWorktreesStrict(repo)
  await _waitForCheckoutIdLearningForTests(repo)
  fsCounts.reads = 0
  const second = await listWorktreesStrict(repo)
  await _waitForCheckoutIdLearningForTests(repo)
  expect(fsCounts.reads).toBe(0)
  expect(second.filter((row) => !row.isMainWorktree).map((row) => row.checkoutId)).toEqual(
    first.filter((row) => !row.isMainWorktree).map((row) => row.checkoutId)
  )
})
