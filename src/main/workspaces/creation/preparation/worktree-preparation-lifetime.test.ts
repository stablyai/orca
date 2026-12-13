import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorktreePreparationOperation } from '../../../git/worktrees/creation/worktree-preparation-operation'
import { listPreparations, startPreparation } from './worktree-create-preparation-pool'
import {
  _resetWorktreeCreatePreparationsForTests,
  consumePreparedWorktreeCreate
} from './worktree-create-preparation'

let root: string
let repoPath: string
let originalWorktrees: string
let materialize: PromiseWithResolvers<void>

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runProcess({ program: 'git', args, cwd })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout.trim()
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-preparation-lifetime-')))
  repoPath = join(root, 'repo')
  materialize = Promise.withResolvers<void>()
  await git(root, 'init', '--quiet', repoPath)
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'core.autocrlf', 'false')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'user.name', 'Test User')
  await writeFile(join(repoPath, 'version.txt'), 'prepared contents\n')
  await git(repoPath, 'add', 'version.txt')
  await git(repoPath, 'commit', '--quiet', '-m', 'initial')
  originalWorktrees = await git(repoPath, 'worktree', 'list', '--porcelain')
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  materialize.resolve()
  vi.useRealTimers()
  vi.restoreAllMocks()
  await _resetWorktreeCreatePreparationsForTests()
  await rm(root, { recursive: true, force: true })
})

function prepare(beforeMaterialization?: Promise<void>): Promise<void> {
  return startPreparation({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    canonicalBase: 'refs/heads/main',
    options: {},
    beforeMaterialization
  })
}

async function pausePreparationAtMaterialization(): Promise<{ preparing: Promise<void> }> {
  const waiting = Promise.withResolvers<void>()
  const waitForMaterialization = WorktreePreparationOperation.prototype.waitForMaterialization
  vi.spyOn(WorktreePreparationOperation.prototype, 'waitForMaterialization').mockImplementation(
    function (this: WorktreePreparationOperation, work) {
      waiting.resolve()
      return waitForMaterialization.call(this, work)
    }
  )
  const preparing = prepare(materialize.promise)
  await Promise.race([waiting.promise, preparing])
  return { preparing }
}

function consume(branch: string) {
  return consumePreparedWorktreeCreate({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    worktreePath: join(root, branch),
    branch
  })
}

async function preparedCheckout() {
  const [{ preparedPath }] = listPreparations()
  return { preparedPath, gitDir: await git(preparedPath, 'rev-parse', '--absolute-git-dir') }
}

async function expectRemoved({
  preparedPath,
  gitDir
}: Awaited<ReturnType<typeof preparedCheckout>>) {
  await vi.waitFor(async () => {
    await expect(lstat(preparedPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(gitDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  expect(await git(repoPath, 'worktree', 'list', '--porcelain')).toBe(originalWorktrees)
}

it('gives a checkout its full ready lifetime after slow preparation and then reclaims it', async () => {
  const { preparing } = await pausePreparationAtMaterialization()
  await vi.advanceTimersByTimeAsync(6 * 60_000)
  materialize.resolve()
  await preparing
  await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)

  const creation = await consume('workspace')
  expect(creation).toMatchObject({ status: 'hit', reset: 'none' })
  expect(await readFile(join(root, 'workspace', 'version.txt'), 'utf8')).toBe('prepared contents\n')
  creation.rearm?.()

  originalWorktrees = await git(repoPath, 'worktree', 'list', '--porcelain')
  await prepare()
  const checkout = await preparedCheckout()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await expectRemoved(checkout)
})

it('rejects a claim at the ready deadline before the expiration timer runs', async () => {
  await prepare()
  const checkout = await preparedCheckout()
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5 * 60_000)

  await expect(consume('expired')).resolves.toEqual({ status: 'miss', reason: 'none_armed' })
  await expectRemoved(checkout)
  await expect(lstat(join(root, 'expired'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('discards preparation that finishes after its work deadline before the expiration timer runs', async () => {
  const { preparing } = await pausePreparationAtMaterialization()
  const checkout = await preparedCheckout()
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 4 * 60 * 60_000)
  materialize.resolve()

  await expect(preparing).rejects.toThrow('The prepared checkout expired.')
  await expectRemoved(checkout)
})

it('adopts the checkout for a caller still approved where it is written into place', async () => {
  await prepare()

  const creation = await consumePreparedWorktreeCreate({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    worktreePath: join(root, 'approved'),
    branch: 'approved',
    beforeAdoption: () => {}
  })

  expect(creation).toMatchObject({ status: 'hit', reset: 'none' })
  expect(await readFile(join(root, 'approved', 'version.txt'), 'utf8')).toBe('prepared contents\n')
})

it('asks its caller again once the preparation is ready, and writes no checkout for one refused', async () => {
  const { preparing } = await pausePreparationAtMaterialization()
  let approved = true
  const creation = consumePreparedWorktreeCreate({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    worktreePath: join(root, 'refused'),
    branch: 'refused',
    beforeAdoption: () => {
      if (!approved) {
        throw new Error('caller_refused')
      }
    }
  })
  const refusal = expect(creation).rejects.toThrow('caller_refused')

  approved = false
  materialize.resolve()
  await preparing
  await refusal

  await expect(lstat(join(root, 'refused'))).rejects.toMatchObject({ code: 'ENOENT' })
  await vi.waitFor(async () => {
    expect(await git(repoPath, 'worktree', 'list', '--porcelain')).toBe(originalWorktrees)
  })
})
