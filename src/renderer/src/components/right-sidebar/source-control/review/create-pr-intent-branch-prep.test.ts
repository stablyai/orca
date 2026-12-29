import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitStageWorktreeScope } from '../../../../../../shared/git/paths/git-stage-worktree-scope'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import { createEditorStore } from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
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

function taskReviewSnapshot(didHitLimit = false) {
  let first = true
  return createCreatePrIntentRunSnapshot({
    initialHead: 'old',
    initialEntries: [
      { area: 'staged', status: 'modified', path: 'a', indexOid: 'a1' },
      { area: 'untracked', status: 'untracked', path: 'c' }
    ],
    initialUpstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 },
    operationTarget: { worktreeId: 'wt', worktreePath: '/repo', target: { kind: 'local' } },
    memberProof: { token: 'reviewed', refresh: async () => 'new' },
    runIsCurrent: () => true,
    bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
    token: {
      repoId: 'repo',
      worktreeId: 'wt',
      worktreePath: '/repo',
      branch: 'topic',
      provider: 'github',
      pinnedCopy: null,
      startedAt: 0
    },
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

it('stages every change when the status listing stops at its limit', async () => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-pr-stage-')))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git('init', '--initial-branch=topic')
    for (const name of ['a', 'b', 'c']) {
      await writeFile(join(repo, name), name)
    }
    const bulkStage = async (args: { filePaths: string[]; scope?: GitStageWorktreeScope }) =>
      args.scope === 'all' ? git('add', '-A') : git('add', '--', ...args.filePaths)
    vi.stubGlobal('window', { api: { git: { bulkStage } } })
    const upstreamStatus = { hasUpstream: false, ahead: 0, behind: 0 }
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
          didHitLimit: true,
          head: undefined,
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown',
          entries: [{ area: 'untracked', status: 'untracked', path: 'a' }]
        },
        upstreamStatus
      })
    })
    await snapshot.refreshIntentSnapshot()

    await expect(snapshot.stageLatestIntentPaths()).resolves.toBe(true)

    expect(git('diff', '--cached', '--name-only')).toBe('a\nb\nc\n')
  } finally {
    await rm(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})

// Security: a saved .gitignore exposed a secret, which one click then committed and pushed.
it.each([false, true])('stages no file a .gitignore edit exposes, capped: %s', async (isCapped) => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-pr-ignore-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '--initial-branch=topic')
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await writeFile(join(repo, '.env'), 'SECRET')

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
        bulkStage: async (args: { filePaths: string[]; scope?: GitStageWorktreeScope }) =>
          args.scope === 'all' ? git('add', '-A') : git('add', '--', ...args.filePaths)
      }
    }
  })
  const store = createEditorStore()
  storeRef.current = store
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
          store.setState({
            gitStatusByWorktree: { 'wt-1': entries },
            gitStatusHugeByWorktree: isCapped ? { 'wt-1': { limit: 1000 } } : {}
          })
          return {
            status: {
              didHitLimit: isCapped,
              branch: 'refs/heads/topic',
              conflictOperation: 'unknown',
              entries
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
    store.getState().setLastKnownDiskSignature(filePath, getDiskBaselineSignature('.env\n'))
    store.getState().setEditorDraft(filePath, '')
    store.getState().markFileDirty(filePath, true)
    if (isCapped) {
      await click()
      expect(git('ls-files', '--cached')).toBe('.gitignore\n')
      expect(git('show', ':.gitignore')).toBe('.env\n')
      expect(store.getState().openFiles[0]?.isDirty).toBe(true)
      return
    }
    await expect(click()).rejects.toThrow(
      'Repository changed. Refresh and review the changes before retrying.'
    )
    expect(git('ls-files', '--cached')).toBe('')

    await click()
    expect(git('ls-files', '--cached')).toBe('.env\n.gitignore\n')
  } finally {
    cleanup()
    await rm(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})
