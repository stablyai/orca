import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import {
  PreparedWorktreeBranchConfigError,
  finalizePreparedWorktree
} from '../../../git/worktrees/creation/worktree-create-preparation'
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

it('checks out matching branches fresh under includeIf.onbranch while still reusing prepared checkouts for non-matching branches', async () => {
  await writeFile(
    join(repoPath, '.gitattributes'),
    'version.txt text\nartifact.sample filter=demo\n'
  )
  await writeFile(join(repoPath, 'artifact.sample'), 'fixture token\n')
  await git(repoPath, 'add', '.gitattributes', 'artifact.sample')
  await git(repoPath, 'commit', '--quiet', '-m', 'Add attributes and filtered fixture')
  await writeFile(
    join(repoPath, '.git', 'checkout-rules.conf'),
    '[includeIf "onbranch:feature/**"]\n\tpath = feature.conf\n'
  )
  await writeFile(
    join(repoPath, '.git', 'feature.conf'),
    [
      '[core]',
      '\tautocrlf = false',
      '\teol = crlf',
      '[filter "demo"]',
      '\tsmudge = sed s/token/expanded/',
      '\tclean = sed s/expanded/token/',
      '\trequired = true',
      ''
    ].join('\n')
  )
  await git(repoPath, 'config', 'core.eol', 'lf')
  await git(repoPath, 'config', 'include.path', 'checkout-rules.conf')
  originalWorktrees = await git(repoPath, 'worktree', 'list', '--porcelain')

  await prepare()
  const checkout = await preparedCheckout()
  expect(await readFile(join(checkout.preparedPath, 'version.txt'), 'utf8')).toBe(
    'prepared contents\n'
  )
  expect(await readFile(join(checkout.preparedPath, 'artifact.sample'), 'utf8')).toBe(
    'fixture token\n'
  )

  const matchingBranch = 'feature/prepared'
  const matchingWorktreePath = join(root, 'feature-prepared')
  const matchingResult = await consumePreparedWorktreeCreate({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    worktreePath: matchingWorktreePath,
    branch: matchingBranch
  })
  expect(matchingResult).toEqual({ status: 'miss', reason: 'branch_checkout_config' })
  // Matching branch skips before claiming, so the healthy prepared checkout stays ready for others.
  expect(listPreparations()).toHaveLength(1)

  await addWorktree(repoPath, matchingWorktreePath, matchingBranch, 'main')
  expect(await readFile(join(matchingWorktreePath, 'version.txt'), 'utf8')).toBe(
    'prepared contents\r\n'
  )
  expect(await readFile(join(matchingWorktreePath, 'artifact.sample'), 'utf8')).toBe(
    'fixture expanded\n'
  )

  // Non-matching branch reuses that exact preserved prepared checkout without re-preparing.
  const nonMatchingWorktreePath = join(root, 'fix-unrelated')
  const nonMatchingResult = await consumePreparedWorktreeCreate({
    repoPath,
    workspaceRoot: root,
    baseBranch: 'main',
    worktreePath: nonMatchingWorktreePath,
    branch: 'fix/unrelated'
  })
  expect(nonMatchingResult).toMatchObject({ status: 'hit', reset: 'none' })
  nonMatchingResult.rearm?.()
  expect(await readFile(join(nonMatchingWorktreePath, 'version.txt'), 'utf8')).toBe(
    'prepared contents\n'
  )
  expect(await readFile(join(nonMatchingWorktreePath, 'artifact.sample'), 'utf8')).toBe(
    'fixture token\n'
  )

  // Direct finalization also refuses matching branches at the owning boundary.
  await prepare()
  const [directEntry] = listPreparations()
  await expect(
    finalizePreparedWorktree(
      repoPath,
      directEntry.preparedPath,
      join(root, 'feature-direct'),
      'feature/direct',
      'main',
      false,
      {},
      directEntry.lockReason,
      directEntry.operation,
      directEntry.lockPath
    )
  ).rejects.toBeInstanceOf(PreparedWorktreeBranchConfigError)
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
