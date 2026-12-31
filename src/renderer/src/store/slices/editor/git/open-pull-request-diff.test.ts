import { describe, expect, it } from 'vitest'
import { EditorViewRecord } from '#shared/rpc-contract/workspace-layout/workspace-layout-editor-file-params'
import { createEditorStore } from '../editor-slice-test-harness'
import {
  buildPullRequestDiffEditorFileId,
  toPullRequestDiffSnapshot
} from './pull-request-diff-identity'
import {
  layoutEditorViewOfOpenFile,
  openFileOfLayoutEditorView
} from '../tabs/open-file-layout-view'
import { getEditorDisplayLabel } from '../presentation/editor-labels'
import { getEditorHeaderOpenFileState } from '@/components/editor/panel/header/editor-header'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import type { PullRequestDiffContext, PullRequestFileDiffEntry } from '../types/open-file'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

const baseEntry: PullRequestFileDiffEntry = {
  path: 'src/app.ts',
  status: 'modified'
}

const basePullRequest: PullRequestDiffContext = {
  repoId: 'repo-1',
  repoPath: '/repo',
  prNumber: 42,
  prRepo: { owner: 'stablyai', repo: 'orca' },
  baseSha: '1111111111111111111111111111111111111111',
  headSha: '2222222222222222222222222222222222222222'
}

const localSourceContext: TaskSourceContext = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'project-a',
  hostId: 'local',
  repoId: 'repo-1',
  accountLabel: 'alice'
}

describe('pull-request editor diff source', () => {
  it('builds distinct tab IDs across PR numbers, commits, paths, repos, hosts, and accounts', () => {
    const idOf = (
      overrides: Partial<PullRequestDiffContext> = {},
      path = baseEntry.path,
      owner: { runtimeEnvironmentId?: string | null; executionHostId?: string } = {}
    ) =>
      buildPullRequestDiffEditorFileId({
        worktreeId: 'wt-1',
        snapshot: toPullRequestDiffSnapshot(
          { ...baseEntry, path },
          { ...basePullRequest, sourceContext: localSourceContext, ...overrides }
        ),
        relativePath: path,
        ...owner
      })

    const baseline = idOf()
    // Case-equivalent repo owner/name and explicit github.com host produce the same identity.
    expect(idOf({ prRepo: { owner: 'StablyAI', repo: 'ORCA', host: 'github.com' } })).toBe(baseline)

    // Every differentiating axis produces a distinct ID.
    const variants = [
      idOf({ prNumber: 43 }),
      idOf({ headSha: '3333333333333333333333333333333333333333' }),
      idOf({ baseSha: '4444444444444444444444444444444444444444' }),
      idOf({}, 'src/other.ts'),
      idOf({ prRepo: { owner: 'stablyai', repo: 'orca', host: 'ghe.example.com' } }),
      idOf({ prRepo: { owner: 'fork-user', repo: 'orca' } }),
      idOf({ repoId: 'repo-2' }),
      idOf({
        sourceContext: { ...localSourceContext, hostId: 'runtime:env-2' }
      }),
      idOf({
        sourceContext: { ...localSourceContext, accountLabel: 'bob' }
      }),
      idOf({}, baseEntry.path, { runtimeEnvironmentId: 'env-2' }),
      idOf({}, baseEntry.path, { executionHostId: 'ssh:box-1' })
    ]

    expect(new Set([baseline, ...variants]).size).toBe(variants.length + 1)
  })

  it('deduplicates repeat opens, focuses the existing tab, and supports folder placement', () => {
    const store = createEditorStore()
    store
      .getState()
      .openPullRequestFileDiff(
        'wt-1',
        '/repo',
        { path: 'src/new.ts', oldPath: 'src/old.ts', status: 'renamed' },
        { ...basePullRequest, sourceContext: localSourceContext },
        'typescript',
        { preview: true, placementWorkspaceId: 'folder:ws-1' }
      )

    expect(store.getState().openFiles).toHaveLength(1)
    const first = store.getState().openFiles[0]!
    expect(first.mode).toBe('diff')
    expect(first.diffSource).toBe('pull-request')
    expect(first.branchOldPath).toBe('src/old.ts')
    expect(first.pullRequestDiff?.oldPath).toBe('src/old.ts')
    expect(first.isPreview).toBe(true)
    expect(store.getState().activeFileIdByWorktree['folder:ws-1']).toBe(first.id)
    expect(store.getState().activeTabTypeByWorktree['folder:ws-1']).toBe('editor')
    expect(getEditorDisplayLabel(first)).toBe('new.ts (PR #42)')
    expect(getEditorHeaderOpenFileState(first)).toEqual({ canOpen: false })

    // Opening a second PR file creates a distinct tab (non-preview so it stays beside the first).
    store
      .getState()
      .openPullRequestFileDiff(
        'wt-1',
        '/repo',
        baseEntry,
        { ...basePullRequest, prNumber: 99, sourceContext: localSourceContext },
        'typescript',
        { placementWorkspaceId: 'folder:ws-1' }
      )
    expect(store.getState().openFiles).toHaveLength(2)
    expect(store.getState().activeFileIdByWorktree['folder:ws-1']).not.toBe(first.id)

    // Re-opening the first PR file non-preview focuses it, promotes preview, and bumps reload nonce.
    store
      .getState()
      .openPullRequestFileDiff(
        'wt-1',
        '/repo',
        { path: 'src/new.ts', oldPath: 'src/old.ts', status: 'renamed' },
        { ...basePullRequest, sourceContext: localSourceContext },
        'typescript',
        { placementWorkspaceId: 'folder:ws-1' }
      )
    expect(store.getState().openFiles).toHaveLength(2)
    expect(store.getState().activeFileIdByWorktree['folder:ws-1']).toBe(first.id)
    const reopened = store.getState().openFiles.find((file) => file.id === first.id)!
    expect(reopened.isPreview).toBe(false)
    expect(reopened.diffContentReloadNonce).toBe(1)
  })

  it('round-trips through layout views and stays transient in persisted workspace sessions', () => {
    const store = createEditorStore()
    const renamedBinary: PullRequestFileDiffEntry = {
      path: 'assets/logo.png',
      oldPath: 'assets/old-logo.png',
      status: 'renamed',
      isBinary: true
    }
    store
      .getState()
      .openPullRequestFileDiff(
        'wt-1',
        '/repo',
        renamedBinary,
        { ...basePullRequest, sourceContext: localSourceContext },
        'plaintext',
        { placementWorkspaceId: 'folder:ws-1' }
      )
    const original = store.getState().openFiles[0]!
    const layoutView = layoutEditorViewOfOpenFile(original, 'folder:ws-1')
    expect(layoutView?.view).toMatchObject({
      mode: 'diff',
      diffSource: 'pull-request',
      branchOldPath: 'assets/old-logo.png',
      pullRequestDiff: {
        provider: 'github',
        repoId: 'repo-1',
        repoPath: '/repo',
        prNumber: 42,
        baseSha: basePullRequest.baseSha,
        headSha: basePullRequest.headSha,
        fileStatus: 'renamed',
        oldPath: 'assets/old-logo.png',
        isBinary: true,
        sourceContext: localSourceContext
      }
    })
    const parsed = EditorViewRecord.parse(JSON.parse(JSON.stringify(layoutView)))
    const restored = openFileOfLayoutEditorView(parsed, {
      entityId: original.id,
      worktreeId: 'folder:ws-1'
    })
    expect(restored).toMatchObject({
      worktreeId: 'wt-1',
      mode: 'diff',
      diffSource: 'pull-request',
      branchOldPath: 'assets/old-logo.png',
      pullRequestDiff: original.pullRequestDiff
    })
    const session = buildEditorSessionData(
      [original],
      {},
      {},
      { 'wt-1': original.id },
      { 'wt-1': 'editor' }
    )
    expect(session.openFilesByWorktree).toEqual({})
    expect(session.activeFileIdByWorktree).toEqual({})
  })

  it('scopes omitted sourceContext by host owner, preserves cross-host placement, and rejects ambiguous twins', () => {
    const store = createEditorStore()
    const [localRepo] = store.getState().repos
    const [localWt] = store.getState().worktreesByRepo['repo-1']!
    store.setState({
      repos: [localRepo, { ...localRepo, executionHostId: 'runtime:paired' }],
      worktreesByRepo: { 'repo-1': [localWt, { ...localWt, hostId: 'runtime:paired' }] }
    })
    const open = store.getState().openPullRequestFileDiff
    expect(() => open('wt-1', '/repo', baseEntry, basePullRequest, 'ts')).toThrow(/ambiguous/i)

    open('wt-1', '/repo', baseEntry, basePullRequest, 'ts', { runtimeEnvironmentId: null })
    open('wt-1', '/repo', baseEntry, basePullRequest, 'ts', {
      runtimeEnvironmentId: 'paired',
      placementWorkspaceId: 'folder:local-folder'
    })
    const [localTab, pairedTab] = store.getState().openFiles
    expect(localTab?.pullRequestDiff?.sourceContext?.hostId).toBe('local')
    expect(pairedTab?.pullRequestDiff?.sourceContext?.hostId).toBe('runtime:paired')
    expect(pairedTab?.id).not.toBe(localTab?.id)
    expect(store.getState().activeFileIdByWorktree['folder:local-folder']).toBe(pairedTab?.id)

    const explicitPaired: TaskSourceContext = { ...localSourceContext, hostId: 'runtime:paired' }
    open(
      'wt-1',
      '/repo',
      { path: 'src/cross-host.ts', status: 'modified' },
      { ...basePullRequest, sourceContext: explicitPaired },
      'ts',
      { runtimeEnvironmentId: null, placementWorkspaceId: 'folder:local-folder' }
    )
    expect(store.getState().openFiles[2]?.pullRequestDiff?.sourceContext).toEqual(explicitPaired)
  })
})
