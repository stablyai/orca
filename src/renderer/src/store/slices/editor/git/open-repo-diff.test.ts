import { afterEach, describe, expect, it } from 'vitest'
import { openWorkspaceDiff } from '@/components/plugins/view/plugin-view-host-actions'
import { useAppStore } from '@/store'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { createWorktreeIdentity } from '../../../../../../shared/worktree/identity'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import type { CommitCompareLike } from '../types/open-file'

// The diff tab of a file in a nested repository is identified by its workspace-relative path, so
// the same repository-relative path in two repositories opens two tabs, and git is told the repo.

const commit: CommitCompareLike = {
  commitOid: 'a'.repeat(40),
  parentOid: 'b'.repeat(40),
  compareRef: 'c'.repeat(40),
  baseRef: 'b'.repeat(40)
}

describe('openCommitDiff repository path', () => {
  it('TC-009-1 stores the repository, the workspace-relative path and the file path inside it', () => {
    const store = createEditorTabsStore()
    store
      .getState()
      .openCommitDiff(
        'wt-1',
        '/repo',
        { path: 'src/a.ts', status: 'modified', oldPath: 'src/old.ts' },
        commit,
        'typescript',
        { repoPath: 'pkg/sub' }
      )

    const [file] = store.getState().openFiles
    expect(file).toMatchObject({
      filePath: '/repo/pkg/sub/src/a.ts',
      relativePath: 'pkg/sub/src/a.ts',
      repoPath: 'pkg/sub',
      diffSource: 'commit',
      branchOldPath: 'src/old.ts'
    })
    expect(file.id).toBe(
      `wt-1::diff::commit::${commit.parentOid}:${commit.commitOid}::pkg/sub::pkg/sub/src/a.ts`
    )
  })

  it('TC-009-2 keeps a root-repository tab exactly as before', () => {
    const store = createEditorTabsStore()
    store
      .getState()
      .openCommitDiff(
        'wt-1',
        '/repo',
        { path: 'src/a.ts', status: 'modified' },
        commit,
        'typescript'
      )

    const [file] = store.getState().openFiles
    expect(file).toMatchObject({ filePath: '/repo/src/a.ts', relativePath: 'src/a.ts' })
    expect(file.repoPath).toBeUndefined()
    expect(file.id).toBe(`wt-1::diff::commit::${commit.parentOid}:${commit.commitOid}::src/a.ts`)
  })

  it('TC-009-1 does not collide when the same workspace path is read through a repo and from the root', () => {
    const store = createEditorTabsStore()
    const open = store.getState().openCommitDiff
    open('wt-1', '/repo', { path: 'a.ts', status: 'modified' }, commit, 'typescript', {
      repoPath: 'pkg'
    })
    open('wt-1', '/repo', { path: 'pkg/a.ts', status: 'modified' }, commit, 'typescript')

    expect(store.getState().openFiles).toHaveLength(2)
    expect(store.getState().openFiles[0].repoPath).toBe('pkg')
    expect(store.getState().openFiles[1].repoPath).toBeUndefined()
  })

  it('TC-009-1 does not collide with the same repository-relative path of another repository', () => {
    const store = createEditorTabsStore()
    const open = store.getState().openCommitDiff
    open('wt-1', '/repo', { path: 'src/a.ts', status: 'modified' }, commit, 'typescript', {
      repoPath: 'pkg/one'
    })
    open('wt-1', '/repo', { path: 'src/a.ts', status: 'modified' }, commit, 'typescript', {
      repoPath: 'pkg/two'
    })

    expect(store.getState().openFiles.map((file) => file.relativePath)).toEqual([
      'pkg/one/src/a.ts',
      'pkg/two/src/a.ts'
    ])
  })
})

describe('openDiff repository path', () => {
  it('TC-009-1 stores the repository for the working-tree diff read', () => {
    const store = createEditorTabsStore()
    store
      .getState()
      .openDiff('wt-1', '/repo/pkg/sub/src/a.ts', 'pkg/sub/src/a.ts', 'typescript', false, {
        repoPath: 'pkg/sub'
      })

    const [file] = store.getState().openFiles
    expect(file).toMatchObject({
      filePath: '/repo/pkg/sub/src/a.ts',
      relativePath: 'pkg/sub/src/a.ts',
      repoPath: 'pkg/sub',
      diffSource: 'unstaged'
    })
  })

  it('TC-009-1 does not collide when the same workspace path is read through a repo and from the root', () => {
    const store = createEditorTabsStore()
    const open = store.getState().openDiff
    open('wt-1', '/repo/pkg/a.ts', 'a.ts', 'typescript', false, { repoPath: 'pkg' })
    open('wt-1', '/repo/pkg/a.ts', 'pkg/a.ts', 'typescript', false)

    expect(store.getState().openFiles).toHaveLength(2)
    expect(store.getState().openFiles[0].repoPath).toBe('pkg')
    expect(store.getState().openFiles[1].repoPath).toBeUndefined()
  })

  it('TC-009-2 leaves the repository unset for a root-repository diff', () => {
    const store = createEditorTabsStore()
    store.getState().openDiff('wt-1', '/repo/src/a.ts', 'src/a.ts', 'typescript', false)

    const [file] = store.getState().openFiles
    expect(file.repoPath).toBeUndefined()
  })
})

describe('plugin diff checkout identity', () => {
  const pairedId = 'identity:wt2:runtime%3Aenv-1:inst-9'
  const worktree = { kind: 'worktree', staged: false } as const
  const request = { kind: 'open-diff', requestId: 'request-1', repo: '', path: 'a.ts' } as const

  function checkout(path: string, owner: 'local' | 'ssh:target' | 'env-1' | 'env-2') {
    const id = `repo::${path}`
    const runtimeOwnerEnvironmentId = owner.startsWith('env-') ? owner : undefined
    const executionHostId = owner === 'ssh:target' ? owner : 'local'
    return makeWorktree({
      id,
      repoId: 'repo',
      path,
      hostId: runtimeOwnerEnvironmentId ? `runtime:${runtimeOwnerEnvironmentId}` : executionHostId,
      runtimeOwnerEnvironmentId,
      identity: createWorktreeIdentity({ worktreeId: id, executionHostId, instanceId: 'inst-9' })
    })
  }

  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it.each(['unstaged', 'commit'])('routes a paired %s diff to its own checkout', (kind) => {
    useAppStore.setState({
      worktreesByRepo: { repo: [checkout('/other', 'env-2'), checkout('/remote', 'env-1')] }
    })
    const source =
      kind === 'commit'
        ? ({
            kind: 'commit',
            compare: commit,
            entry: { path: 'a.ts', status: 'modified' }
          } as const)
        : worktree

    expect(openWorkspaceDiff({ ...request, workspaceId: pairedId, source })).toEqual({
      requestId: 'request-1',
      ok: true
    })
    expect(useAppStore.getState().openFiles).toMatchObject([
      { worktreeId: 'repo::/remote', filePath: '/remote/a.ts', diffSource: kind }
    ])
  })

  it.each([
    ['local', 'identity:wt2:local:inst-9'],
    ['ssh:target', 'identity:wt2:ssh%3Atarget:inst-9']
  ] as const)('keeps exact %s identities distinct from paired identities', (host, workspaceId) => {
    useAppStore.setState({ worktreesByRepo: { repo: [checkout('/direct', host)] } })

    expect(openWorkspaceDiff({ ...request, workspaceId, source: worktree })).toMatchObject({
      ok: true
    })
    expect(useAppStore.getState().openFiles).toMatchObject([
      { worktreeId: 'repo::/direct', filePath: '/direct/a.ts' }
    ])
  })

  it('rejects both a different environment and an ownerless row with the same instance', () => {
    useAppStore.setState({
      worktreesByRepo: { repo: [checkout('/other', 'env-2'), checkout('/local', 'local')] }
    })

    expect(
      openWorkspaceDiff({ ...request, workspaceId: pairedId, source: worktree })
    ).toMatchObject({
      ok: false,
      code: 'workspace_not_found'
    })
    expect(useAppStore.getState().openFiles).toEqual([])
  })
})
