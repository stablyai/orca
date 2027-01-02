import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitStageWorktreeScope } from '#shared/git/paths/git-stage-worktree-scope'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import { createEditorStore } from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
import { SyncRequiresReviewError } from '@/lib/source-control/remote/source-control-remote-error'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { getWorktreeOperationStore } from '../panel/worktree-operation-store'
import { runCreatePrIntentBranchPrep } from './create-pr-intent-branch-prep'
import { createCreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'

const storeRef = vi.hoisted((): { current: ReturnType<typeof createEditorStore> | null } => ({
  current: null
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeRef.current?.getState() } }))

afterEach(() => {
  vi.unstubAllGlobals()
})

const fastForwardContext = {
  operationTarget: {
    worktreeId: 'wt',
    worktreePath: '/repo',
    ownerHostId: 'local' as const,
    target: { kind: 'local' as const }
  },
  token: {
    repoId: 'repo',
    worktreeId: 'wt',
    worktreePath: '/repo',
    branch: 'topic',
    provider: 'github' as const,
    pinnedCopy: {
      worktreeId: 'wt',
      hostId: 'local' as const,
      connectionId: undefined,
      transport: { kind: 'local' as const }
    },
    startedAt: 0
  }
}

function taskReviewSnapshot(didHitLimit = false) {
  let first = true
  return createCreatePrIntentRunSnapshot({
    initialHead: 'old',
    initialEntries: [
      { area: 'staged', status: 'modified', path: 'a', indexOid: 'a1' },
      { area: 'untracked', status: 'untracked', path: 'c' }
    ],
    initialUpstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 },
    ...fastForwardContext,
    memberProof: { token: 'reviewed', refresh: async () => 'new' },
    runIsCurrent: () => true,
    bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
    refreshGitStatusForCreatePrIntent: async () => {
      const before = first
      first = false
      return {
        status: {
          didHitLimit,
          head: before ? 'old' : 'new',
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown' as const,
          entries: [
            {
              area: 'staged' as const,
              status: 'modified' as const,
              path: 'a',
              indexOid: before ? 'a1' : 'b2'
            },
            { area: 'untracked' as const, status: 'untracked' as const, path: 'c' }
          ]
        },
        upstreamStatus: { hasUpstream: true, ahead: 0, behind: before ? 1 : 0 }
      }
    }
  })
}

it('rejects a replaced staged blob across a task fast-forward before auto-staging another file', async () => {
  const snapshot = taskReviewSnapshot()
  await expect(snapshot.refreshIntentSnapshot()).resolves.toBe(true)
  await expect(snapshot.refreshIntentSnapshot('fast-forward')).rejects.toThrow(/changed/)
})

it('stops before staging or committing files newly exposed by a fast-forward', async () => {
  let behind = 1
  const preparation = runCreatePrIntentBranchPrep({
    ...fastForwardContext,
    operationStore: getWorktreeOperationStore(null, null, undefined),
    runRemoteAction: async () => {
      behind = 0
      return { status: 'ok' }
    },
    generateCommitMessageForCreatePrIntent: async () => ({ ok: false }),
    handleCommit: async () => expect.unreachable('Unexpected commit'),
    setCreatePrIntentNotice: () => {},
    updateCommitDraft: () => {},
    snapshot: createCreatePrIntentRunSnapshot({
      ...fastForwardContext,
      initialHead: 'old',
      initialEntries: [],
      initialUpstreamStatus: { hasUpstream: true, ahead: 0, behind },
      runIsCurrent: () => true,
      bulkOperation: {
        begin: () => expect.unreachable('Unexpected staging'),
        finish: () => {},
        clearSelection: () => {}
      },
      refreshGitStatusForCreatePrIntent: async () => ({
        status: {
          head: behind ? 'old' : 'new',
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown',
          entries: behind ? [] : [{ path: 'z.env', area: 'untracked', status: 'untracked' }]
        },
        upstreamStatus: { hasUpstream: true, ahead: 0, behind }
      })
    })
  })
  await expect(preparation).rejects.toBeInstanceOf(SyncRequiresReviewError)
})

it('requires a complete list before staging and committing, including on retry', async () => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-pr-stage-')))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git('init', '--initial-branch=topic')
    await writeFile(join(repo, 'a'), 'a')
    const bulkStage = async (args: { filePaths: string[]; scope?: GitStageWorktreeScope }) =>
      args.scope === 'all' ? git('add', '-A') : git('add', '--', ...args.filePaths)
    vi.stubGlobal('window', { api: { git: { bulkStage } } })
    const upstreamStatus = { hasUpstream: false, ahead: 0, behind: 0 }
    let capped = true
    const snapshot = createCreatePrIntentRunSnapshot({
      initialHead: null,
      initialEntries: [],
      initialUpstreamStatus: upstreamStatus,
      operationTarget: { worktreeId: 'wt', worktreePath: repo, target: { kind: 'local' } },
      runIsCurrent: () => true,
      bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
      token: {
        repoId: 'repo',
        worktreeId: 'wt',
        worktreePath: repo,
        branch: 'topic',
        provider: 'github',
        pinnedCopy: null,
        startedAt: 0
      },
      refreshGitStatusForCreatePrIntent: async () => ({
        status: {
          didHitLimit: capped,
          head: undefined,
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown',
          entries: capped
            ? [{ area: 'staged', status: 'added', path: 'a' }]
            : [{ area: 'untracked', status: 'untracked', path: 'a' }]
        },
        upstreamStatus
      })
    })
    const incomplete = /show all changes/
    await expect(snapshot.refreshIntentSnapshot()).rejects.toThrow(incomplete)
    await expect(snapshot.refreshIntentSnapshot()).rejects.toThrow(incomplete)
    expect(git('diff', '--cached', '--name-only')).toBe('')

    capped = false
    await snapshot.refreshIntentSnapshot()
    capped = true
    await expect(snapshot.refreshIntentSnapshot('fast-forward')).rejects.toThrow(incomplete)
    await expect(snapshot.refreshIntentSnapshot('commit-failed')).resolves.toBe(false)

    // A fresh complete read permits staging. A later cap must still prevent the commit.
    capped = false
    await snapshot.refreshIntentSnapshot()
    await writeFile(join(repo, 'b'), 'b')
    capped = true
    await expect(snapshot.stageLatestIntentPaths()).rejects.toThrow(incomplete)
    expect(git('diff', '--cached', '--name-only')).toBe('a\n')
  } finally {
    await rm(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})

// Security: a saved .gitignore exposed a secret, which one click then committed and pushed.
it.each([false, true])('stops before staging newly exposed files, capped: %s', async (cap) => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-pr-ignore-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '--initial-branch=topic')
  await writeFile(join(repo, '.gitignore'), 'z.env\n')
  await writeFile(join(repo, 'z.env'), 'SECRET')

  const events = new EventTarget()
  vi.stubGlobal('window', {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    setTimeout,
    clearTimeout,
    api: {
      fs: {
        writeFile: async (args: { filePath: string; content: string }) => {
          await writeFile(args.filePath, args.content)
          return { ok: true }
        }
      },
      git: {
        bulkStage: async (args: { filePaths: string[] }) => git('add', '--', ...args.filePaths)
      }
    }
  })
  const store = createEditorStore()
  storeRef.current = store
  let limit = cap ? 1 : 0
  const click = () => {
    const upstreamStatus = { hasUpstream: false, ahead: 0, behind: 0 }
    const operationTarget = {
      worktreeId: 'wt-1',
      worktreePath: repo,
      target: { kind: 'local' as const }
    }
    const token = {
      repoId: 'repo',
      worktreeId: 'wt-1',
      worktreePath: repo,
      branch: 'topic',
      provider: 'github' as const,
      pinnedCopy: null,
      startedAt: 0
    }
    return runCreatePrIntentBranchPrep({
      generateCommitMessageForCreatePrIntent: async () => ({ ok: false }),
      handleCommit: async () => false,
      operationStore: getWorktreeOperationStore(null, null, undefined),
      operationTarget,
      runRemoteAction: async () => ({ status: 'superseded' }),
      setCreatePrIntentNotice: () => {},
      token,
      updateCommitDraft: () => {},
      snapshot: createCreatePrIntentRunSnapshot({
        initialHead: null,
        initialEntries: [],
        initialUpstreamStatus: upstreamStatus,
        operationTarget,
        runIsCurrent: () => true,
        bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
        token,
        refreshGitStatusForCreatePrIntent: async () => {
          const untracked = git('ls-files', '--others', '--exclude-standard').split('\n')
          const staged = git('ls-files', '--cached').split('\n')
          const entries: GitStatusEntry[] = [
            ...untracked.filter(Boolean).map((path) => ({
              path,
              area: 'untracked' as const,
              status: 'untracked' as const
            })),
            ...staged
              .filter(Boolean)
              .map((path) => ({ path, area: 'staged' as const, status: 'added' as const }))
          ]
          const didHitLimit = limit > 0 && entries.length > limit
          if (didHitLimit) {
            entries.length = limit
          }
          store.setState({ gitStatusByWorktree: { 'wt-1': entries } })
          return {
            status: {
              branch: 'refs/heads/topic',
              conflictOperation: 'unknown',
              entries,
              didHitLimit
            },
            upstreamStatus
          }
        }
      })
    })
  }
  const cleanup = attachEditorAutosaveController(store)
  try {
    const filePath = join(repo, '.gitignore')
    store.getState().openFile({
      filePath,
      relativePath: '.gitignore',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().setLastKnownDiskSignature(filePath, getDiskBaselineSignature('z.env\n'))
    store.getState().setEditorDraft(filePath, '')
    store.getState().markFileDirty(filePath, true)
    await expect(click()).rejects.toThrow(cap ? /show all changes/ : /Repository changed/)
    if (cap) {
      await expect(click()).rejects.toThrow(/show all changes/)
      limit = 0
    }
    expect(git('ls-files', '--cached')).toBe('')

    await click()
    expect(git('ls-files', '--cached')).toBe('.gitignore\nz.env\n')
  } finally {
    cleanup()
    await rm(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})
