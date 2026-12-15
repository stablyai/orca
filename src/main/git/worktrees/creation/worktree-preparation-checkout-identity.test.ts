import { execFileSync } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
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
    const root = await realpath(await mkdtemp(join(tmpdir(), 'topo-prep-identity-')))
    tempDirs.push(root)
    const repo = join(root, 'repo')
    await mkdir(join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), 'init\n')
    await writeFile(join(repo, 'src', 'app.ts'), 'export const value = 1\n')
    execFileSync('git', ['add', 'README.md', 'src/app.ts'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })
    await mkdir(join(root, '.topo-preparing'), { recursive: true })
    return { root, repo }
  }

  async function setupPreparedWorktree() {
    const { root, repo } = await setupRepo()
    const prepared = join(
      root,
      '.topo-preparing',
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
      '.topo-preparing',
      `${process.pid}-22222222-2222-4222-8222-222222222222`
    )
    const reason = createWorktreePreparationLockReason('session-modern')
    const lockPath = await addLockedWorktreePreparation(repo, prepared, 'HEAD', reason, {})

    const recorded = await readFile(join(dirname(lockPath), 'topo-checkout-identity'), 'utf8')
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
      '.topo-preparing',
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

  it('reclaims orphaned dead-pid .topo-preparing checkouts backed by a durable ownership marker while preserving unowned, foreign-machine, repaired, and nested-worktree directories', async () => {
    const { root, repo } = await setupRepo()
    const deadPid = 999_999
    const prepRoot = join(root, '.topo-preparing')
    const machine = profileStateAccessMachineIdentity()
    expect(machine).toBeTruthy()
    const deadReason = (id: string, host = machine) =>
      `${WORKTREE_CREATE_PREPARATION_LOCK_PREFIX}${deadPid}:${id}${host ? `:machine=${host}` : ''}`

    // 1. Real Topo preparation whose git admin registration is subsequently lost (must be reclaimed + marker removed last).
    const orphanId = `${deadPid}-66666666-6666-4666-8666-666666666666`
    const orphaned = join(prepRoot, orphanId)
    await prepareWorktreeCreateCheckout(repo, orphaned, 'HEAD', deadReason('orphan-owned'), {})
    const orphanedAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: orphaned,
      encoding: 'utf8'
    }).trim()
    await rm(orphanedAdmin, { recursive: true, force: true })
    const orphanMarker = join(prepRoot, `${orphanId}.topo-prep.json`)
    expect((await lstat(orphanMarker)).isFile()).toBe(true)

    // 2. Unowned checkout with a copied/dangling .git file and NO Topo marker must be preserved.
    const unowned = join(prepRoot, `${deadPid}-77777777-7777-4777-8777-777777777777`)
    execFileSync('git', ['worktree', 'add', '--detach', unowned], { cwd: repo })
    const unownedAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: unowned,
      encoding: 'utf8'
    }).trim()
    await rm(unownedAdmin, { recursive: true, force: true })
    await writeFile(join(unowned, 'user-edits.txt'), 'unowned user work\n')

    // 3. Orphaned preparation issued by another machine on a shared disk must be preserved.
    const otherHostId = `${deadPid}-88888888-8888-4888-8888-888888888888`
    const otherHostOrphan = join(prepRoot, otherHostId)
    await prepareWorktreeCreateCheckout(
      repo,
      otherHostOrphan,
      'HEAD',
      deadReason('other-host', 'other-machine-id'),
      {}
    )
    const otherHostAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: otherHostOrphan,
      encoding: 'utf8'
    }).trim()
    await rm(otherHostAdmin, { recursive: true, force: true })

    // 4. Orphaned preparation repaired in place to point to a live worktree admin must be preserved.
    const repairedId = `${deadPid}-99999999-9999-4999-8999-999999999999`
    const repaired = join(prepRoot, repairedId)
    await prepareWorktreeCreateCheckout(repo, repaired, 'HEAD', deadReason('repaired'), {})
    const repairedAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: repaired,
      encoding: 'utf8'
    }).trim()
    await rm(repairedAdmin, { recursive: true, force: true })
    const liveWorktree = join(root, 'live-wt')
    execFileSync('git', ['worktree', 'add', '--detach', liveWorktree], { cwd: repo })
    const liveAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: liveWorktree,
      encoding: 'utf8'
    }).trim()
    await writeFile(join(repaired, '.git'), `gitdir: ${liveAdmin}\n`)

    // 5. Orphaned preparation containing a registered descendant worktree must be preserved.
    const parentOrphanId = `${deadPid}-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`
    const parentOrphan = join(prepRoot, parentOrphanId)
    await prepareWorktreeCreateCheckout(repo, parentOrphan, 'HEAD', deadReason('parent-orphan'), {})
    const parentAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: parentOrphan,
      encoding: 'utf8'
    }).trim()
    await rm(parentAdmin, { recursive: true, force: true })
    const nestedRegistered = join(parentOrphan, 'nested-child-wt')
    execFileSync('git', ['worktree', 'add', '--detach', nestedRegistered], { cwd: repo })

    const originalKill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid === deadPid && signal === 0) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
      }
      return originalKill(pid, signal)
    })

    // Exercise concurrent coalescing across an omitted root plus two distinct workspace roots.
    const secondRoot = join(root, 'second-workspace-root')
    const secondPrepRoot = join(secondRoot, '.topo-preparing')
    await mkdir(secondPrepRoot, { recursive: true })
    const secondOrphanId = `${deadPid}-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`
    const secondOrphan = join(secondPrepRoot, secondOrphanId)
    await prepareWorktreeCreateCheckout(repo, secondOrphan, 'HEAD', deadReason('second-root'), {})
    const secondAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: secondOrphan,
      encoding: 'utf8'
    }).trim()
    await rm(secondAdmin, { recursive: true, force: true })

    // Preexisting unrelated file at marker path must survive discard even when lockReason includes machine identity.
    const collidingId = `${process.pid}-cccccccc-cccc-4ccc-8ccc-cccccccccccc`
    const collidingPrep = join(prepRoot, collidingId)
    const collidingMarker = join(prepRoot, `${collidingId}.topo-prep.json`)
    await writeFile(collidingMarker, 'unrelated user file\n')
    const collidingReason = createWorktreePreparationLockReason('session-collision', machine)
    await addLockedWorktreePreparation(repo, collidingPrep, 'HEAD', collidingReason, {})
    await expect(
      performDiscardPreparedWorktree(repo, collidingPrep, {}, collidingReason)
    ).resolves.toBe('removed')
    expect(await readFile(collidingMarker, 'utf8')).toBe('unrelated user file\n')

    // Interrupted dead-PID quarantine (`.reclaiming-<deadPid>-<uuid>`) must be recovered along with its marker.
    const interruptedId = `${deadPid}-dddddddd-dddd-4ddd-8ddd-dddddddddddd`
    const interruptedOrig = join(prepRoot, interruptedId)
    await prepareWorktreeCreateCheckout(
      repo,
      interruptedOrig,
      'HEAD',
      deadReason('interrupted'),
      {}
    )
    const interruptedAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: interruptedOrig,
      encoding: 'utf8'
    }).trim()
    await rm(interruptedAdmin, { recursive: true, force: true })
    const interruptedQuarantine = join(
      prepRoot,
      `${interruptedId}.reclaiming-${deadPid}-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`
    )
    const interruptedMarker = join(prepRoot, `${interruptedId}.topo-prep.json`)
    await rename(interruptedOrig, interruptedQuarantine)

    // Live-PID quarantine must retain BOTH the quarantine tree and its ownership marker.
    const liveQuarantineId = `${deadPid}-ffffffff-ffff-4fff-8fff-ffffffffffff`
    const liveQuarantineOrig = join(prepRoot, liveQuarantineId)
    await prepareWorktreeCreateCheckout(
      repo,
      liveQuarantineOrig,
      'HEAD',
      deadReason('live-quarantine'),
      {}
    )
    const liveQuarantineAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: liveQuarantineOrig,
      encoding: 'utf8'
    }).trim()
    await rm(liveQuarantineAdmin, { recursive: true, force: true })
    const liveQuarantineDir = join(
      prepRoot,
      `${liveQuarantineId}.reclaiming-${process.pid}-12121212-1212-4121-8121-121212121212`
    )
    const liveQuarantineMarker = join(prepRoot, `${liveQuarantineId}.topo-prep.json`)
    await rename(liveQuarantineOrig, liveQuarantineDir)

    // Interrupted dead-PID quarantine containing a locked live Topo preparation descendant must be preserved.
    const nestedPrepQuarantineId = `${deadPid}-13131313-1313-4131-8131-131313131313`
    const nestedPrepOrig = join(prepRoot, nestedPrepQuarantineId)
    await prepareWorktreeCreateCheckout(
      repo,
      nestedPrepOrig,
      'HEAD',
      deadReason('nested-prep-quarantine'),
      {}
    )
    const nestedPrepAdmin = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: nestedPrepOrig,
      encoding: 'utf8'
    }).trim()
    await rm(nestedPrepAdmin, { recursive: true, force: true })
    const nestedPrepQuarantine = join(
      prepRoot,
      `${nestedPrepQuarantineId}.reclaiming-${deadPid}-14141414-1414-4141-8141-141414141414`
    )
    const nestedPrepMarker = join(prepRoot, `${nestedPrepQuarantineId}.topo-prep.json`)
    await rename(nestedPrepOrig, nestedPrepQuarantine)
    const nestedLivePrep = join(nestedPrepQuarantine, 'nested-live-prep')
    await addLockedWorktreePreparation(
      repo,
      nestedLivePrep,
      'HEAD',
      createWorktreePreparationLockReason('nested-live-prep', machine),
      {}
    )

    await Promise.all([
      startStalePreparationCleanup(repo, repo, {}),
      startStalePreparationCleanup(repo, repo, {}, root),
      startStalePreparationCleanup(repo, repo, {}, secondRoot)
    ])
    await resetStalePreparationCleanupForTests()

    await expect(lstat(orphaned)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(orphanMarker)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(secondOrphan)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(interruptedQuarantine)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(interruptedMarker)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await lstat(liveQuarantineDir)).isDirectory()).toBe(true)
    expect((await lstat(liveQuarantineMarker)).isFile()).toBe(true)
    expect((await lstat(nestedPrepQuarantine)).isDirectory()).toBe(true)
    expect((await lstat(nestedLivePrep)).isDirectory()).toBe(true)
    expect((await lstat(nestedPrepMarker)).isFile()).toBe(true)
    expect(await readFile(join(unowned, 'user-edits.txt'), 'utf8')).toBe('unowned user work\n')
    expect((await lstat(otherHostOrphan)).isDirectory()).toBe(true)
    expect((await lstat(repaired)).isDirectory()).toBe(true)
    expect((await lstat(nestedRegistered)).isDirectory()).toBe(true)
  })
})
