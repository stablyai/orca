// Real Git + real POSIX sh: verifies the combined WSL lock & marker probe preserves every
// PR #76730 security and correctness boundary (locks, replacement, symlinks, quoting, errors).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type * as WorktreeListing from '../../git/worktrees/catalog/worktree-listing'
import type * as WorktreeListReader from '../../git/worktrees/catalog/worktree-list-reader'
import type * as WorkspaceHooks from '../../workspace-hooks/hooks'
import { runRegisteredArchiveHook } from '../../ipc/worktrees/removal/registered-local-worktree-preflight'
import { captureAcceptedCheckoutGuard } from './worktree-removal-gitdir-identity'
import { checkRegistrationBeforeTeardown, probeWorktreeLock } from './worktree-removal-lock'

const execFileAsync = promisify(execFile)
const DISTRO = 'Ubuntu'

const wslTestState = vi.hoisted(() => {
  const state: {
    failWslWith: { code: number; stdout?: string; stderr?: string; timedOut?: boolean } | undefined
    lastScript: string
    hideGitOnSh: boolean
    refreshedRows: GitWorktreeInfo[] | undefined
    refreshError: Error | undefined
    commonDirOverride: string | null | undefined
    commonDirCalls: number
  } = {
    failWslWith: undefined,
    lastScript: '',
    hideGitOnSh: false,
    refreshedRows: undefined,
    refreshError: undefined,
    commonDirOverride: undefined,
    commonDirCalls: 0
  }
  return state
})

vi.mock('@orca/process-host', () => ({
  runProcess: async (request: { program: string; args?: readonly string[] }) => {
    const args = request.args ?? []
    expect(request.program.toLowerCase()).toMatch(/wsl\.exe$/)
    expect(args.slice(0, 5)).toEqual(['-d', DISTRO, '--exec', 'sh', '-c'])
    wslTestState.lastScript = args[5] ?? ''
    if (wslTestState.failWslWith) {
      return {
        code: wslTestState.failWslWith.code,
        stdout: wslTestState.failWslWith.stdout ?? '',
        stderr: wslTestState.failWslWith.stderr ?? '',
        timedOut: wslTestState.failWslWith.timedOut ?? false
      }
    }
    const script = args[5] ?? ''
    const command = wslTestState.hideGitOnSh ? `git() { return 127; }; ${script}` : script
    try {
      const { stdout, stderr } = await execFileAsync('sh', ['-c', command], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024
      })
      return { code: 0, stdout, stderr, timedOut: false }
    } catch (error: unknown) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'number'
          ? error.code
          : 1
      const stdout =
        typeof error === 'object' &&
        error !== null &&
        'stdout' in error &&
        typeof error.stdout === 'string'
          ? error.stdout
          : ''
      const stderr =
        typeof error === 'object' &&
        error !== null &&
        'stderr' in error &&
        typeof error.stderr === 'string'
          ? error.stderr
          : ''
      return { code, stdout, stderr, timedOut: false }
    }
  }
}))

vi.mock('../../git/worktrees/catalog/worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListing>()
  return {
    ...actual,
    listWorktreesStrict: async (...args: Parameters<typeof actual.listWorktreesStrict>) => {
      if (wslTestState.refreshError) {
        throw wslTestState.refreshError
      }
      if (wslTestState.refreshedRows) {
        return wslTestState.refreshedRows
      }
      return actual.listWorktreesStrict(...args)
    }
  }
})

vi.mock('../../git/worktrees/catalog/worktree-list-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListReader>()
  return {
    ...actual,
    readRepoCommonDirFromGit: async (
      ...args: Parameters<typeof actual.readRepoCommonDirFromGit>
    ) => {
      wslTestState.commonDirCalls += 1
      if (wslTestState.commonDirOverride !== undefined) {
        return wslTestState.commonDirOverride
      }
      return actual.readRepoCommonDirFromGit(...args)
    }
  }
})

vi.mock('../../workspace-hooks/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceHooks>()
  return {
    ...actual,
    runHook: async (...args: Parameters<typeof WorkspaceHooks.runHook>) => {
      await args[5]?.verifyCheckout?.()
      return { success: true, output: '', exitCode: 0 }
    }
  }
})

let scratchDir = ''
let repoLinuxPath = ''
let repoUncPath = ''
let repo: Repo

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function addWorktree(
  name: string,
  dirName = name,
  targetRepoPath = repoLinuxPath
): Promise<{
  linuxPath: string
  uncPath: string
  info: GitWorktreeInfo
}> {
  const linuxPath = join(scratchDir, dirName)
  await git(['worktree', 'add', '-q', linuxPath, '-b', name], targetRepoPath)
  const head = await git(['rev-parse', 'HEAD'], linuxPath)
  const uncPath = toWindowsWslUncPath(linuxPath, DISTRO)
  return {
    linuxPath,
    uncPath,
    info: {
      path: uncPath,
      head,
      branch: `refs/heads/${name}`,
      isBare: false,
      isMainWorktree: false
    }
  }
}

// Executes the real WSL Linux shell scripts (`stat -c`) via native `sh`, which requires GNU/BusyBox stat.
describe.runIf(process.platform === 'linux')('WSL worktree removal lock and marker probe', () => {
  beforeEach(async () => {
    wslTestState.failWslWith = undefined
    wslTestState.lastScript = ''
    wslTestState.hideGitOnSh = false
    wslTestState.refreshedRows = undefined
    wslTestState.refreshError = undefined
    wslTestState.commonDirOverride = undefined
    wslTestState.commonDirCalls = 0
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-wsl-lock-check-')))
    repoLinuxPath = join(scratchDir, 'repo')
    await mkdir(repoLinuxPath)
    await git(['init', '-q', '-b', 'main'], repoLinuxPath)
    await git(['config', 'user.email', 'lock@example.invalid'], repoLinuxPath)
    await git(['config', 'user.name', 'Lock Test'], repoLinuxPath)
    await writeFile(join(repoLinuxPath, 'seed.txt'), 'seed\n')
    await git(['add', '-A'], repoLinuxPath)
    await git(['commit', '-qm', 'seed'], repoLinuxPath)
    repoUncPath = toWindowsWslUncPath(repoLinuxPath, DISTRO)
    repo = { id: 'repo-wsl', path: repoUncPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await rm(scratchDir, { recursive: true, force: true })
  })
  it('detects a newly locked worktree and preserves locked: true even if refresh listing fails', async () => {
    const wt = await addWorktree('feature')
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })
    await git(['worktree', 'lock', '--reason', 'active work', wt.linuxPath], repoLinuxPath)

    wslTestState.refreshedRows = [{ ...wt.info, locked: true, lockReason: 'active work' }]
    const refreshed = await checkRegistrationBeforeTeardown(repo, wt.info, guard, {
      wslDistro: DISTRO
    })
    expect(refreshed.locked).toBe(true)
    expect(refreshed.lockReason).toBe('active work')

    wslTestState.refreshedRows = undefined
    wslTestState.refreshError = new Error('git worktree list failed')
    const fallback = await checkRegistrationBeforeTeardown(repo, wt.info, guard, {
      wslDistro: DISTRO
    })
    expect(fallback.locked).toBe(true)
  })

  it('refuses a checkout recreated under the same admin name with a new .git inode', async () => {
    const wt = await addWorktree('recreated')
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })

    // Hold the old .git file open so the recreated file gets a distinct inode.
    const oldGitFile = await open(join(wt.linuxPath, '.git'), 'r')
    try {
      await git(['worktree', 'remove', '--force', wt.linuxPath], repoLinuxPath)
      await git(['worktree', 'add', '-q', wt.linuxPath, '-b', 'recreated-new'], repoLinuxPath)
    } finally {
      await oldGitFile.close()
    }

    await expect(
      checkRegistrationBeforeTeardown(repo, wt.info, guard, { wslDistro: DISTRO })
    ).rejects.toThrow(`A different checkout is now at ${wt.uncPath}`)
  })

  it('refuses a deleted .git marker, a directory .git, and a symlink .git before teardown', async () => {
    const wt = await addWorktree('mutated')
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })
    const gitPath = join(wt.linuxPath, '.git')

    await unlink(gitPath)
    await expect(
      checkRegistrationBeforeTeardown(repo, wt.info, guard, { wslDistro: DISTRO })
    ).rejects.toThrow(`A different checkout is now at ${wt.uncPath}`)

    await mkdir(gitPath)
    await expect(
      checkRegistrationBeforeTeardown(repo, wt.info, guard, { wslDistro: DISTRO })
    ).rejects.toThrow(`A different checkout is now at ${wt.uncPath}`)

    await rm(gitPath, { recursive: true, force: true })
    await symlink(join(repoLinuxPath, '.git', 'worktrees', 'mutated'), gitPath)
    await expect(
      checkRegistrationBeforeTeardown(repo, wt.info, guard, { wslDistro: DISTRO })
    ).rejects.toThrow(`A different checkout is now at ${wt.uncPath}`)
  })

  it('accepts a git-annex symlink during archive hook verification and refuses a swapped symlink', async () => {
    const wt = await addWorktree('annexed')
    await addWorktree('sibling')
    const gitPath = join(wt.linuxPath, '.git')
    await unlink(gitPath)
    await symlink(join(repoLinuxPath, '.git', 'worktrees', 'annexed'), gitPath)

    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, {
      wslDistro: DISTRO,
      recognizeAnnexLink: true
    })
    expect(guard.gitdir).toContain('#symlink:')

    await expect(
      runRegisteredArchiveHook({
        repo,
        registeredWorktree: wt.info,
        worktreeId: `${repo.id}::${wt.uncPath}`,
        localOptions: { wslDistro: DISTRO },
        hooks: { scripts: { archive: 'echo ok' } },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubbed runHook does not read projectStore.
        projectStore: {} as never,
        allowFailure: false,
        checkoutGuard: guard
      })
    ).resolves.toBeUndefined()

    await unlink(gitPath)
    await symlink(join(repoLinuxPath, '.git', 'worktrees', 'sibling'), gitPath)
    await expect(
      runRegisteredArchiveHook({
        repo,
        registeredWorktree: wt.info,
        worktreeId: `${repo.id}::${wt.uncPath}`,
        localOptions: { wslDistro: DISTRO },
        hooks: { scripts: { archive: 'echo ok' } },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubbed runHook does not read projectStore.
        projectStore: {} as never,
        allowFailure: false,
        checkoutGuard: guard
      })
    ).rejects.toThrow(`A different checkout is now at ${wt.uncPath}`)
  })

  it('safely quotes WSL paths containing spaces, quotes, and shell metacharacters without injection', async () => {
    const sentinel = join(scratchDir, 'injected')
    const trickyDir = `wt 'quote' "dbl" $HOME $(touch ${sentinel}) \`id\` ;#*&`
    const wt = await addWorktree('tricky', trickyDir)
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })

    const unlocked = await checkRegistrationBeforeTeardown(repo, wt.info, guard, {
      wslDistro: DISTRO
    })
    expect(unlocked.locked).not.toBe(true)
    expect(existsSync(sentinel)).toBe(false)

    await git(['worktree', 'lock', wt.linuxPath], repoLinuxPath)
    wslTestState.refreshedRows = [{ ...wt.info, locked: true }]
    const locked = await checkRegistrationBeforeTeardown(repo, wt.info, guard, {
      wslDistro: DISTRO
    })
    expect(locked.locked).toBe(true)
    expect(existsSync(sentinel)).toBe(false)
  })

  it('resolves bare repos and fails closed on WSL command failure or unreadable .git', async () => {
    const bareLinuxPath = join(scratchDir, 'bare.git')
    await git(['clone', '--bare', '-q', repoLinuxPath, bareLinuxPath], scratchDir)
    const bareRepo: Repo = {
      id: 'bare-wsl',
      path: toWindowsWslUncPath(bareLinuxPath, DISTRO),
      displayName: 'bare',
      badgeColor: '',
      addedAt: 0
    }
    const wt = await addWorktree('bare-wt', 'bare-wt', bareLinuxPath)
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })

    // Force resolve-common (git absent in non-login sh) so the common-dir re-probe path executes.
    wslTestState.hideGitOnSh = true
    wslTestState.commonDirOverride = bareRepo.path
    const unlocked = await checkRegistrationBeforeTeardown(bareRepo, wt.info, guard, {
      wslDistro: DISTRO
    })
    expect(unlocked.locked).not.toBe(true)
    expect(wslTestState.commonDirCalls).toBe(1)

    // WSL failure (including exit 7 without the unlocked stdout prefix) must fail closed via refresh.
    wslTestState.hideGitOnSh = false
    for (const failure of [
      { code: 1, stderr: 'WSL distro stopped\n' },
      { code: 7, stdout: '', stderr: 'stat: No such file or directory\n' }
    ]) {
      wslTestState.failWslWith = failure
      wslTestState.refreshedRows = [wt.info]
      await expect(
        checkRegistrationBeforeTeardown(bareRepo, wt.info, guard, { wslDistro: DISTRO })
      ).rejects.toThrow(CheckoutIdentityRefusal)
    }

    // Unreadable .git (EACCES) must fail closed rather than looking absent or unlocked.
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      wslTestState.failWslWith = undefined
      const gitPath = join(wt.linuxPath, '.git')
      await chmod(gitPath, 0o000)
      try {
        await expect(
          checkRegistrationBeforeTeardown(bareRepo, wt.info, guard, { wslDistro: DISTRO })
        ).rejects.toThrow(/Permission denied/i)
      } finally {
        await chmod(gitPath, 0o644)
      }
    }
  })

  it('omits guest marker read when a WSL repo lists a drive-mounted checkout without wslDistro override', async () => {
    const wt = await addWorktree('drive-wt')
    const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })
    const driveCheckout: GitWorktreeInfo = {
      ...wt.info,
      path: 'C:\\src\\drive-wt'
    }
    // Stub a single WSL lock response without marker payload (matching includeMarker: false).
    wslTestState.failWslWith = { code: 0, stdout: 'unlocked' }

    const probe = await probeWorktreeLock(repo, driveCheckout, guard.gitdir, {})
    expect(probe).toEqual({ status: 'unlocked' })
    expect(wslTestState.lastScript).not.toContain('orca_meta=')
  })
})
