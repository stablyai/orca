import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SyncModule from '../../../../shared/worktree/base-refs/local-base-branch-sync'
import type * as BaseRefreshModule from './worktree-base-refresh'
import {
  localBaseBranchCommonDir,
  readLocalBaseBranchSyncStatus,
  syncLocalBaseBranch,
  undoLocalBaseBranchSyncOnHost
} from './local-base-branch-sync-commands'

// An Undo held at the Git call, so a test can act while it runs.
const undoGate = vi.hoisted(() => {
  const gate: { hold?: Promise<void>; entered?: () => void } = {}
  return gate
})
vi.mock('../../../../shared/worktree/base-refs/local-base-branch-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof SyncModule>()
  return {
    ...actual,
    undoLocalBaseBranchSync: async (...args: Parameters<typeof actual.undoLocalBaseBranchSync>) => {
      undoGate.entered?.()
      await undoGate.hold
      return actual.undoLocalBaseBranchSync(...args)
    }
  }
})

// The next repository read held, so a test can act while an operation checks who owns it.
const ownerReadGate = vi.hoisted(() => {
  const gate: { hold?: Promise<void>; entered?: () => void } = {}
  return gate
})
vi.mock('./worktree-base-refresh', async (importOriginal) => {
  const actual = await importOriginal<typeof BaseRefreshModule>()
  return {
    ...actual,
    localBaseBranchGit: (...args: Parameters<typeof actual.localBaseBranchGit>) => {
      const git = actual.localBaseBranchGit(...args)
      return {
        ...git,
        exec: async (gitArgs: string[], cwd: string) => {
          const hold = ownerReadGate.hold
          if (hold && gitArgs.includes('--git-common-dir')) {
            ownerReadGate.hold = undefined
            ownerReadGate.entered?.()
            await hold
          }
          return git.exec(gitArgs, cwd)
        }
      }
    }
  }
})

// Real Git through the production runner: the stdin transaction, the post-admission recheck and the receipts.

const roots: string[] = []

// Why: keep the user's global/system Git config (hooks, signing, case handling) out of these repos.
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-local-base-sync-config-'))
  roots.push(root)
  await writeFile(join(root, 'empty-gitconfig'), '')
  // Hooks, `git bisect run` and `rebase --exec` export these; they would point Git at the launching repo.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty-gitconfig'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  undoGate.hold = undefined
  undoGate.entered = undefined
  ownerReadGate.hold = undefined
  ownerReadGate.entered = undefined
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

/** `main` has one commit origin/main lacks and is checked out nowhere. */
async function createRepo(): Promise<{ repoPath: string; localOid: string; remoteOid: string }> {
  const root = await mkdtemp(join(tmpdir(), 'orca-local-base-sync-host-'))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '--quiet', repoPath])
  git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  git(repoPath, ['config', 'user.email', 'test@example.com'])
  git(repoPath, ['config', 'user.name', 'Test User'])
  git(repoPath, ['config', 'commit.gpgsign', 'false'])
  await writeFile(join(repoPath, 'version.txt'), 'one\n')
  git(repoPath, ['add', 'version.txt'])
  git(repoPath, ['commit', '--quiet', '-m', 'one'])
  const base = git(repoPath, ['rev-parse', 'HEAD'])
  git(repoPath, ['commit', '--quiet', '--allow-empty', '-m', 'local'])
  const localOid = git(repoPath, ['rev-parse', 'HEAD'])
  git(repoPath, ['checkout', '--quiet', '-b', 'develop', base])
  const tree = git(repoPath, ['rev-parse', `${base}^{tree}`])
  const remoteOid = git(repoPath, ['commit-tree', tree, '-p', base, '-m', 'upstream'])
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', remoteOid])
  return { repoPath, localOid, remoteOid }
}

const operation = (repoPath: string, operationId: string, callerId = 'desktop-renderer') => ({
  repoPath,
  operationId,
  callerId
})

describe('local base branch Sync on the host', () => {
  it('moves the branch in one transaction and undoes it once, for the caller that started it', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    const request = { localBranch: 'main', localOid, remoteOid }
    const id = 'op-aaaaaaaaaaaaaaaa'

    expect(await syncLocalBaseBranch(operation(repoPath, id), request)).toEqual({
      status: 'synced',
      backupBranch: 'main-backup'
    })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(remoteOid)
    expect(git(repoPath, ['rev-parse', 'main-backup'])).toBe(localOid)

    // The same id never writes twice; another caller learns nothing and cannot undo.
    expect(await syncLocalBaseBranch(operation(repoPath, id), request)).toMatchObject({
      status: 'synced'
    })
    expect(await readLocalBaseBranchSyncStatus(operation(repoPath, id, 'other-client'))).toEqual({
      status: 'unknown'
    })
    expect(await undoLocalBaseBranchSyncOnHost(operation(repoPath, id, 'other-client'))).toEqual({
      status: 'failed',
      reason: 'not_eligible'
    })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(remoteOid)

    expect(await undoLocalBaseBranchSyncOnHost(operation(repoPath, id))).toEqual({
      status: 'restored',
      backupBranch: 'main-backup'
    })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(localOid)
    expect(git(repoPath, ['rev-parse', 'main-backup'])).toBe(localOid)

    // Undo is single-use, even after the branch is back where Sync found it.
    git(repoPath, ['update-ref', 'refs/heads/main', remoteOid, localOid])
    expect(await undoLocalBaseBranchSyncOnHost(operation(repoPath, id))).toEqual({
      status: 'failed',
      reason: 'not_eligible'
    })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(remoteOid)
  })

  it('answers an operation only on the repository it ran in', async () => {
    const first = await createRepo()
    const second = await createRepo()
    const id = 'op-bbbbbbbbbbbbbbbb'
    await syncLocalBaseBranch(operation(first.repoPath, id), {
      localBranch: 'main',
      localOid: first.localOid,
      remoteOid: first.remoteOid
    })

    expect(await readLocalBaseBranchSyncStatus(operation(second.repoPath, id))).toEqual({
      status: 'unknown'
    })
    expect(await undoLocalBaseBranchSyncOnHost(operation(second.repoPath, id))).toEqual({
      status: 'failed',
      reason: 'not_eligible'
    })
    expect(await readLocalBaseBranchSyncStatus(operation(first.repoPath, id))).toMatchObject({
      status: 'synced'
    })
  })

  it('writes nothing when the branch is checked out', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    git(repoPath, ['checkout', '--quiet', 'main'])

    expect(
      await syncLocalBaseBranch(operation(repoPath, 'op-cccccccccccccccc'), {
        localBranch: 'main',
        localOid,
        remoteOid
      })
    ).toEqual({ status: 'failed', reason: 'checked_out' })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(localOid)
    expect(git(repoPath, ['branch', '--list', 'main-backup'])).toBe('')
    expect(git(repoPath, ['status', '--porcelain'])).toBe('')
  })

  it('keeps Undo usable after a refusal, and uses it up on a restore', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    const id = 'op-dddddddddddddddd'
    await syncLocalBaseBranch(operation(repoPath, id), { localBranch: 'main', localOid, remoteOid })
    git(repoPath, ['checkout', '--quiet', 'main'])

    expect(await undoLocalBaseBranchSyncOnHost(operation(repoPath, id))).toEqual({
      status: 'failed',
      reason: 'checked_out'
    })
    git(repoPath, ['checkout', '--quiet', 'develop'])
    expect(await undoLocalBaseBranchSyncOnHost(operation(repoPath, id))).toEqual({
      status: 'restored',
      backupBranch: 'main-backup'
    })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(localOid)
  })

  it('joins a repeated id sent while the first call runs, and writes once', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    const request = { localBranch: 'main', localOid, remoteOid }
    const id = 'op-eeeeeeeeeeeeeeee'

    const [first, repeat] = await Promise.all([
      syncLocalBaseBranch(operation(repoPath, id), request),
      syncLocalBaseBranch(operation(repoPath, id), request)
    ])

    expect(first).toEqual({ status: 'synced', backupBranch: 'main-backup' })
    expect(repeat).toEqual(first)
    expect(git(repoPath, ['branch', '--list', 'main-backup*'])).toBe('main-backup')
  })

  it('never expires or evicts a receipt while its Undo runs', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    const request = { localBranch: 'main', localOid, remoteOid }
    const id = 'op-ffffffffffffffff'
    await syncLocalBaseBranch(operation(repoPath, id), request)
    let release: () => void = () => {}
    undoGate.hold = new Promise((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      undoGate.entered = resolve
    })
    const undoing = undoLocalBaseBranchSyncOnHost(operation(repoPath, id))
    try {
      await entered

      // Two hours on, and more settled operations than the table holds.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000)
      for (let index = 0; index < 40; index += 1) {
        await syncLocalBaseBranch(operation(join(repoPath, 'missing'), `op-fill-${index}`), request)
      }

      // Still the same operation: its id joins it instead of starting a second write.
      expect(await syncLocalBaseBranch(operation(repoPath, id), request)).toEqual({
        status: 'synced',
        backupBranch: 'main-backup'
      })
      expect(git(repoPath, ['branch', '--list', 'main-backup*'])).toBe('main-backup')
    } finally {
      release()
    }
    expect(await undoing).toEqual({ status: 'restored', backupBranch: 'main-backup' })
  })

  it('refuses an Undo whose receipt expired and was replaced while ownership was read', async () => {
    const { repoPath, localOid, remoteOid } = await createRepo()
    const request = { localBranch: 'main', localOid, remoteOid }
    const id = 'op-gggggggggggggggg'
    await syncLocalBaseBranch(operation(repoPath, id), request)
    let release: () => void = () => {}
    ownerReadGate.hold = new Promise((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      ownerReadGate.entered = resolve
    })
    const undoing = undoLocalBaseBranchSyncOnHost(operation(repoPath, id))
    try {
      await entered
      // While Undo reads who owns the receipt, it expires and a new operation takes its id.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000)
      expect(await readLocalBaseBranchSyncStatus(operation(repoPath, id))).toEqual({
        status: 'unknown'
      })
      expect(await syncLocalBaseBranch(operation(repoPath, id), request)).toEqual({
        status: 'failed',
        reason: 'changed'
      })
    } finally {
      release()
    }
    expect(await undoing).toEqual({ status: 'failed', reason: 'not_eligible' })
    expect(git(repoPath, ['rev-parse', 'main'])).toBe(remoteOid)
  })
})

describe('repository identity', () => {
  const printing = (stdout: string) => ({ exec: async () => ({ stdout }) })

  // WSL Git names a linked checkout's common dir by its Linux path; status and Undo from another
  // checkout of the same Windows-drive repo must still find their receipt.
  it('names one repository from its main and linked checkouts under WSL Git', async () => {
    const options = { wslDistro: 'Ubuntu' }
    expect(
      await localBaseBranchCommonDir(
        printing('/mnt/c/Users/dev/repo/.git\n'),
        'C:\\Users\\dev\\repo-task',
        options,
        'win32'
      )
    ).toBe(
      await localBaseBranchCommonDir(printing('.git\n'), 'C:\\Users\\dev\\repo', options, 'win32')
    )
  })

  it('keeps Linux repositories whose names differ only in Unicode form apart', async () => {
    const composed = '/tmp/caf\u00e9/.git\n'
    const decomposed = '/tmp/cafe\u0301/.git\n'
    const key = (stdout: string, platform: NodeJS.Platform) =>
      localBaseBranchCommonDir(printing(stdout), '/tmp', {}, platform)
    expect(await key(composed, 'linux')).not.toBe(await key(decomposed, 'linux'))
    expect(await key(composed, 'darwin')).toBe(await key(decomposed, 'darwin'))
  })
})
