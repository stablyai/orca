import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _waitForCheckoutIdLearningForTests } from '../../git/worktrees/catalog/checkout-id'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { assertNestedWorktreeRemovalApproval } from './nested-worktree-removal-plan'
import { assertShownCheckout } from './shown-checkout'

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

it('protects a replacement after a later list recovers an unreadable registration', async () => {
  const file = join(repo, '.git', 'worktrees', 'wt', 'commondir')
  renameSync(file, `${file}.away`)
  const shown = (await listed()).checkoutId
  await _waitForCheckoutIdLearningForTests(repo)
  renameSync(`${file}.away`, file)
  const now = performance.now.bind(performance)
  using _clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + 5_000)
  await listed()
  await _waitForCheckoutIdLearningForTests(repo)
  readd()
  await expect(check(shown)).rejects.toThrow('Orca left it in place')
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
