import { execFileSync } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readCheckoutId } from '../../git/worktrees/catalog/checkout-id'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { assertNestedWorktreeRemovalApproval } from './nested-worktree-removal-plan'
import { assertShownCheckout } from './shown-checkout'

const disk = vi.hoisted((): { hangs: string; held: (() => void)[] } => ({ hangs: '', held: [] }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  return {
    ...real,
    stat: (...args: Parameters<typeof real.stat>) =>
      disk.hangs && String(args[0]).endsWith(disk.hangs)
        ? new Promise<void>((answer) => disk.held.push(answer)).then(() => real.stat(...args))
        : real.stat(...args)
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
afterEach(() => {
  disk.hangs = ''
  rmSync(root, { recursive: true, force: true })
})

it('keeps the shown worktree deletable through work, a rebuilt .git, a move and a repair', async () => {
  const shown = (await listed()).checkoutId
  expect(shown).toMatch(/^wt@\d+$/)
  writeFileSync(join(worktree, 'note'), 'x')
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-q', '-m', 'work')
  git(worktree, 'checkout', '-q', '-b', 'two')
  rmSync(join(worktree, '.git'))
  git(repo, 'worktree', 'repair')
  const moved = join(root, 'moved')
  git(repo, 'worktree', 'move', worktree, moved)
  await expect(check(shown, moved)).resolves.toBeUndefined()
})

it('refuses a worktree re-added at the same path and branch, then accepts it once shown', async () => {
  const shown = (await listed()).checkoutId
  readd()
  const refresh = vi.fn()
  await expect(check(shown, worktree, refresh)).rejects.toThrow('Orca left it in place')
  expect(refresh).toHaveBeenCalledOnce()
  const current = (await listed()).checkoutId
  await expect(check(current)).resolves.toBeUndefined()
  git(repo, 'worktree', 'move', worktree, join(root, 'moved'))
  await expect(assertShownCheckout(repo, worktree, shown, {}, refresh, current)).rejects.toThrow(
    'Orca left it in place'
  )
})

it('checks nothing when the list had no id or an older client sends none', async () => {
  await expect(check(null)).resolves.toBeUndefined()
  await expect(check(undefined)).resolves.toBeUndefined()
})

it('refuses a reviewed nested plan whose worktree was re-added at the same commit', async () => {
  const plan = [await listed()]
  expect(() => assertNestedWorktreeRemovalApproval(plan, plan)).not.toThrow()
  readd()
  const now = [await listed()]
  expect(() => assertNestedWorktreeRemovalApproval(now, plan)).toThrow('Review the worktrees again')
})

it('refuses when a doubled record of the path appears after the list was shown', async () => {
  const shown = (await listed()).checkoutId
  const records = join(repo, '.git', 'worktrees')
  cpSync(join(records, 'wt'), join(records, 'copy'), { recursive: true })
  await expect(check(shown)).rejects.toThrow('Orca left it in place')
})

it('holds one file worker while an id read hangs, and lists the ids again once it answers', async () => {
  disk.hangs = 'commondir'
  expect(await listed()).not.toHaveProperty('checkoutId')
  expect(await listed()).not.toHaveProperty('checkoutId')
  expect(disk.held).toHaveLength(1)
  disk.hangs = ''
  disk.held[0]!()
  await expect.poll(async () => (await listed()).checkoutId).toMatch(/^wt@\d+$/)
})

it('lets no later read queue behind a hanging one whose own caller was cancelled', async () => {
  disk.held = []
  disk.hangs = 'commondir'
  const cancel = new AbortController()
  const cancelled = listWorktreesStrict(repo, { signal: cancel.signal })
  await expect.poll(() => disk.held.length).toBe(1)
  cancel.abort()
  await cancelled
  await listed()
  const later = await Promise.race([
    readCheckoutId(repo, worktree).then(() => 'answered'),
    new Promise((resolve) => setImmediate(resolve, 'queued'))
  ])
  expect(later).toBe('answered')
  disk.hangs = ''
  disk.held[0]!()
  await expect.poll(async () => (await listed()).checkoutId).toMatch(/^wt@\d+$/)
})
