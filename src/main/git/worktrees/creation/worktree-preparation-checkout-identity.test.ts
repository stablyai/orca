import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWorktreePreparationLockReason,
  WORKTREE_CREATE_PREPARATION_LOCK_PREFIX
} from '../../../../shared/worktree/creation/create-preparation'
import { profileStateAccessMachineIdentity } from '../../../persistence/profile-state/access/profile-state-access-identity'
import {
  resetStalePreparationCleanupForTests,
  startStalePreparationCleanup
} from '../../../workspaces/creation/preparation/worktree-create-preparation-stale-cleanup'
import { prepareWorktreeCreateCheckout } from './worktree-create-preparation'
import { addLockedWorktreePreparation } from './worktree-preparation-add'
import { performDiscardPreparedWorktree } from './worktree-preparation-discard'
import {
  lockWorktreePreparation,
  WorktreePreparationLockOwnershipError
} from './worktree-preparation-lock'

describe('prepared checkout identity guard when .git is missing', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    await resetStalePreparationCleanupForTests()
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function setupRepo() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-prep-identity-')))
    tempDirs.push(root)
    const repo = join(root, 'repo')
    await mkdir(join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), 'init\n')
    await writeFile(join(repo, 'src', 'app.ts'), 'export const value = 1\n')
    execFileSync('git', ['add', 'README.md', 'src/app.ts'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })
    await mkdir(join(root, '.orca-preparing'), { recursive: true })
    return { root, repo }
  }

  async function setupPreparedWorktree() {
    const { root, repo } = await setupRepo()
    const prepared = join(
      root,
      '.orca-preparing',
      `${process.pid}-11111111-1111-4111-8111-111111111111`
    )
    execFileSync('git', ['worktree', 'add', '--detach', prepared], { cwd: repo })
    const reason = createWorktreePreparationLockReason('session-1')
    await lockWorktreePreparation(prepared, reason, {})
    return { repo, prepared, reason }
  }

  it('refuses to erase a replacement directory containing user files', async () => {
    const { repo, prepared, reason } = await setupPreparedWorktree()
    await rm(prepared, { recursive: true, force: true })
    await mkdir(prepared, { recursive: true })
    await writeFile(join(prepared, 'user-notes.txt'), 'do not delete\n')

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).rejects.toBeInstanceOf(
      WorktreePreparationLockOwnershipError
    )
    expect(await readFile(join(prepared, 'user-notes.txt'), 'utf8')).toBe('do not delete\n')
    await expect(readFile(join(prepared, '.git'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('still reclaims the original prepared directory when only its .git file was deleted', async () => {
    const { repo, prepared, reason } = await setupPreparedWorktree()
    await writeFile(join(prepared, 'partial.txt'), 'partial\n')
    await rm(join(prepared, '.git'))

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).resolves.toBe(
      'removed'
    )
    await expect(readFile(join(prepared, 'partial.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('records checkout identity via addLockedWorktreePreparation and reclaims when .git is missing', async () => {
    const { root, repo } = await setupRepo()
    const prepared = join(
      root,
      '.orca-preparing',
      `${process.pid}-22222222-2222-4222-8222-222222222222`
    )
    const reason = createWorktreePreparationLockReason('session-modern')
    const lockPath = await addLockedWorktreePreparation(repo, prepared, 'HEAD', reason, {})

    const recorded = await readFile(join(dirname(lockPath), 'orca-checkout-identity'), 'utf8')
    expect(recorded).toMatch(/^\d+:\d+:\d+\n$/)

    await mkdir(join(prepared, 'src'), { recursive: true })
    await writeFile(join(prepared, 'src', 'partial.ts'), 'partial\n')
    await rm(join(prepared, '.git'))

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).resolves.toBe(
      'removed'
    )
    await expect(lstat(prepared)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(dirname(lockPath))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' })
    ).not.toContain(prepared)
  })

  it('refuses to erase a replacement directory or symlink when prepared via addLockedWorktreePreparation', async () => {
    const { root, repo } = await setupRepo()
    const prepared = join(
      root,
      '.orca-preparing',
      `${process.pid}-33333333-3333-4333-8333-333333333333`
    )
    const reason = createWorktreePreparationLockReason('session-replaced')
    await addLockedWorktreePreparation(repo, prepared, 'HEAD', reason, {})

    await rm(prepared, { recursive: true, force: true })
    await mkdir(prepared, { recursive: true })
    await writeFile(join(prepared, 'user-notes.txt'), 'keep me\n')

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).rejects.toBeInstanceOf(
      WorktreePreparationLockOwnershipError
    )
    expect(await readFile(join(prepared, 'user-notes.txt'), 'utf8')).toBe('keep me\n')
    await expect(readFile(join(prepared, '.git'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    const targetDir = join(root, 'user-target')
    await mkdir(targetDir, { recursive: true })
    await writeFile(join(targetDir, 'important.txt'), 'never delete\n')
    await rm(prepared, { recursive: true, force: true })
    await symlink(targetDir, prepared, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).rejects.toBeInstanceOf(
      WorktreePreparationLockOwnershipError
    )
    expect(await readFile(join(targetDir, 'important.txt'), 'utf8')).toBe('never delete\n')
  })

  it('refuses to erase a directory missing .git when no checkout identity was recorded', async () => {
    const { root, repo } = await setupRepo()
    const prepared = join(
      root,
      '.orca-preparing',
      `${process.pid}-44444444-4444-4444-8444-444444444444`
    )
    const reason = createWorktreePreparationLockReason('session-legacy-no-identity')
    execFileSync(
      'git',
      ['worktree', 'add', '--detach', '--lock', '--reason', reason, prepared, 'HEAD'],
      { cwd: repo }
    )
    await writeFile(join(prepared, 'unverified.txt'), 'must preserve\n')
    await rm(join(prepared, '.git'))

    await expect(performDiscardPreparedWorktree(repo, prepared, {}, reason)).rejects.toBeInstanceOf(
      WorktreePreparationLockOwnershipError
    )
    expect(await readFile(join(prepared, 'unverified.txt'), 'utf8')).toBe('must preserve\n')
    await expect(readFile(join(prepared, '.git'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reclaims a stale dead-pid preparation with missing .git during startStalePreparationCleanup', async () => {
    const { root, repo } = await setupRepo()
    const deadPid = 999_999
    const prepared = join(
      root,
      '.orca-preparing',
      `${deadPid}-55555555-5555-4555-8555-555555555555`
    )
    const machine = profileStateAccessMachineIdentity()
    const reason = `${WORKTREE_CREATE_PREPARATION_LOCK_PREFIX}${deadPid}:session-stale${machine ? `:machine=${machine}` : ''}`

    await prepareWorktreeCreateCheckout(repo, prepared, 'HEAD', reason, {})
    expect(await readFile(join(prepared, 'src', 'app.ts'), 'utf8')).toBe('export const value = 1\n')
    await rm(join(prepared, '.git'))

    const originalKill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid === deadPid && signal === 0) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
      }
      return originalKill(pid, signal)
    })

    await startStalePreparationCleanup(repo, repo, {})
    await resetStalePreparationCleanupForTests()

    await expect(lstat(prepared)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' })
    ).not.toContain(prepared)
  })

  it('reclaims orphaned dead-pid .orca-preparing checkouts whose git registration is gone while preserving foreign, live, and user directories', async () => {
    const { root, repo } = await setupRepo()
    const otherRepo = join(root, 'other-repo')
    await mkdir(otherRepo, { recursive: true })
    execFileSync('git', ['init'], { cwd: otherRepo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: otherRepo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: otherRepo })
    await writeFile(join(otherRepo, 'README.md'), 'other\n')
    execFileSync('git', ['add', 'README.md'], { cwd: otherRepo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: otherRepo })

    const deadPid = 999_999
    const prepRoot = join(root, '.orca-preparing')

    // Orphaned preparation of this repo: git admin dir removed after checkout creation.
    const orphaned = join(prepRoot, `${deadPid}-66666666-6666-4666-8666-666666666666`)
    execFileSync('git', ['worktree', 'add', '--detach', orphaned], { cwd: repo })
    const orphanedAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: orphaned,
      encoding: 'utf8'
    }).trim()
    await rm(orphanedAdmin, { recursive: true, force: true })

    // Orphaned preparation belonging to another repo sharing the same workspaceRoot.
    const foreignOrphan = join(prepRoot, `${deadPid}-77777777-7777-4777-8777-777777777777`)
    execFileSync('git', ['worktree', 'add', '--detach', foreignOrphan], { cwd: otherRepo })
    const foreignAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: foreignOrphan,
      encoding: 'utf8'
    }).trim()
    await rm(foreignAdmin, { recursive: true, force: true })

    // Live-PID orphaned directory must be preserved.
    const liveOrphan = join(prepRoot, `${process.pid}-88888888-8888-4888-8888-888888888888`)
    execFileSync('git', ['worktree', 'add', '--detach', liveOrphan], { cwd: repo })
    const liveAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: liveOrphan,
      encoding: 'utf8'
    }).trim()
    await rm(liveAdmin, { recursive: true, force: true })

    // Plain user directory with a preparation-shaped name and no .git pointer must be preserved.
    const userDir = join(prepRoot, `${deadPid}-99999999-9999-4999-8999-999999999999`)
    await mkdir(userDir, { recursive: true })
    await writeFile(join(userDir, 'notes.txt'), 'keep me\n')

    const originalKill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid === deadPid && signal === 0) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
      }
      return originalKill(pid, signal)
    })

    await startStalePreparationCleanup(repo, repo, {}, root)
    await resetStalePreparationCleanupForTests()

    await expect(lstat(orphaned)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await lstat(foreignOrphan)).isDirectory()).toBe(true)
    expect((await lstat(liveOrphan)).isDirectory()).toBe(true)
    expect(await readFile(join(userDir, 'notes.txt'), 'utf8')).toBe('keep me\n')
  })
})
