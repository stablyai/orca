import { describe, expect, it } from 'vitest'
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
