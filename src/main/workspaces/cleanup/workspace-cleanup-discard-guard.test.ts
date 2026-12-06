import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  createWorkspaceCleanupDiscardGuard,
  verifyWorkspaceCleanupDiscardHead
} from './workspace-cleanup-discard-guard'
import { parseWorktreeList } from '../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { mergeWorktree } from '../../ipc/worktrees/metadata/worktree-metadata-merge'
import { buildWorkspaceCleanupCandidate } from '../../ipc/workspace-cleanup/workspace-cleanup-candidate'
import { createWorkspaceCleanupRepoRefs } from '../../ipc/workspace-cleanup/workspace-cleanup-merge-evidence'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'

it('pins a detached commit without overwriting another recovery ref and refuses a checkout identity change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-cleanup-discard-head-'))
  const git = async (...args: string[]) =>
    (await gitExecFileAsync(args, { cwd: root })).stdout.trim()
  const commit = async (content: string) => {
    await writeFile(join(root, 'tracked.txt'), content)
    await git('add', 'tracked.txt')
    await git(
      '-c',
      'user.name=Cleanup fixture',
      '-c',
      'user.email=cleanup@example.invalid',
      'commit',
      '-m',
      content
    )
    return git('rev-parse', 'HEAD')
  }
  try {
    await git('init')
    const head = await commit('first')
    await git('checkout', '--detach', head)
    const checkout = parseWorktreeList(await git('worktree', 'list', '--porcelain'))[0]!
    expect(checkout.branch).toBe('')
    const repo = { id: 'repo', path: root, displayName: 'repo', badgeColor: '', addedAt: 0 }
    const candidate = await buildWorkspaceCleanupCandidate({
      repo,
      worktree: mergeWorktree(repo.id, checkout, undefined),
      scannedAt: Date.now(),
      route: { kind: 'local', hostId: 'local' },
      prCache: {},
      skipGit: true,
      forceGitCheck: false,
      findAutomationRun: () => undefined,
      repoRefs: createWorkspaceCleanupRepoRefs(repo)
    })
    expect(candidate.git.detachedHead).toBe(head)
    const expected = { ref: null, head }
    await verifyWorkspaceCleanupDiscardHead(checkout, expected)
    await verifyWorkspaceCleanupDiscardHead(checkout, expected)
    const ref = `refs/orca/cleanup/detached/${head}`
    expect(await git('rev-parse', '--verify', ref)).toBe(head)

    await git('checkout', '-b', 'replacement')
    await expect(verifyWorkspaceCleanupDiscardHead(checkout, expected)).rejects.toThrow(
      'Checkout branch or HEAD changed'
    )
    const replacement = await commit('replacement')
    await git('checkout', '--detach', head)
    await git('update-ref', ref, replacement)
    await expect(verifyWorkspaceCleanupDiscardHead(checkout, expected)).rejects.toThrow()
    expect(await git('rev-parse', '--verify', ref)).toBe(replacement)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps edits and newly ignored files created during the final decision await before forced deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-cleanup-discard-activity-'))
  const checkoutPath = join(root, 'checkout')
  const git = async (cwd: string, ...args: string[]) =>
    (await gitExecFileAsync(args, { cwd })).stdout.trim()
  const day = 86_400_000
  const now = Date.now() + 60 * day
  try {
    await git(root, 'init')
    await writeFile(join(root, 'tracked.txt'), 'original')
    await mkdir(join(root, 'config'))
    await writeFile(join(root, 'config', 'tracked.txt'), 'configuration directory')
    await writeFile(join(root, '.gitignore'), 'config/.env\n')
    await git(root, 'add', '.')
    await git(
      root,
      '-c',
      'user.name=Cleanup',
      '-c',
      'user.email=cleanup@example.invalid',
      'commit',
      '-m',
      'seed'
    )
    await git(root, 'worktree', 'add', '-b', 'abandoned', checkoutPath)
    await writeFile(join(checkoutPath, 'tracked.txt'), 'abandoned local work')
    const checkout = parseWorktreeList(await git(root, 'worktree', 'list', '--porcelain')).find(
      (row) => row.branch === 'refs/heads/abandoned'
    )!
    const workspace: WorkspaceCleanupWorkspace = {
      ref: {
        worktreeId: 'r::checkout',
        repoId: 'r',
        repoName: 'r',
        displayName: 'abandoned',
        path: checkoutPath,
        branch: 'abandoned'
      },
      repo: { id: 'r', path: root, displayName: 'r', badgeColor: '', addedAt: 0 },
      policy: {
        source: 'global',
        inactiveActionSupported: false,
        rules: {
          ...getDefaultWorkspaceCleanupRules(),
          keepWhen: 'any-local-files',
          inactive: { enabled: true, action: 'delete', afterDays: 14, discardLocalChanges: true }
        }
      },
      input: {
        reasons: ['inactive'],
        blockers: ['dirty-files'],
        lastActivityAt: now - 45 * day,
        git: {
          clean: false,
          checkedAt: now,
          upstreamAhead: 0,
          upstreamBehind: 0,
          localChangesLastActivityAt: 0,
          localBranch: { ref: checkout.branch, head: checkout.head }
        }
      },
      paneAgentStates: new Map(),
      removing: true,
      identity: 'r::checkout',
      folderSiblings: [],
      localFolderKey: null,
      findPairedHeldFolders: async () => new Set(),
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    }
    let editDuringDecision: 'tracked' | 'ignored' | undefined
    const guard = createWorkspaceCleanupDiscardGuard({
      workspace,
      now: () => now,
      readCurrent: async () => [workspace],
      decide: async (rows) => {
        if (editDuringDecision !== undefined) {
          const path = join(
            checkoutPath,
            editDuringDecision === 'tracked' ? 'tracked.txt' : 'config/.env'
          )
          await writeFile(path, 'fresh external work')
          const fresh = new Date(now)
          await utimes(path, fresh, fresh)
        }
        return rows.map((row) => evaluateWorkspaceCleanup(row.input, row.policy, now))
      }
    })
    await guard(checkout)
    editDuringDecision = 'tracked'
    await expect(guard(checkout)).rejects.toThrow('no longer eligible for automatic discard')
    expect(await readFile(join(checkoutPath, 'tracked.txt'), 'utf8')).toBe('fresh external work')
    const old = new Date(now - 45 * day)
    await utimes(join(checkoutPath, 'tracked.txt'), old, old)
    editDuringDecision = 'ignored'
    await expect(guard(checkout)).rejects.toThrow('no longer eligible for automatic discard')
    expect(await readFile(join(checkoutPath, 'config', '.env'), 'utf8')).toBe('fresh external work')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
