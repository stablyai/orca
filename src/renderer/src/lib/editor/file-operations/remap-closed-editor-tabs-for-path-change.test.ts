// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { prepareClosedEditorMove } from './remap-closed-editor-tabs-for-path-change'

it('keeps a later file rename when a parent folder move rolls back', () => {
  const before = useAppStore.getState()
  const worktreeId = 'repo::/repo'
  const folder = {
    worktreeId,
    worktreePath: '/repo',
    owner: { worktreeId, runtimeEnvironmentId: null, sshHostId: null },
    fromPath: '/repo/docs',
    toPath: '/repo/guides'
  }
  try {
    useAppStore.setState({
      recentlyClosedEditorTabsByWorktree: {
        [worktreeId]: [
          {
            worktreeId,
            mode: 'edit',
            language: 'markdown',
            filePath: '/repo/docs/a.md',
            relativePath: 'docs/a.md'
          }
        ]
      }
    })
    const state = useAppStore.getState()
    const finishFolder = prepareClosedEditorMove(folder, state, [])
    const finishFile = prepareClosedEditorMove(
      { ...folder, fromPath: '/repo/guides/a.md', toPath: '/repo/guides/b.ts' },
      state,
      []
    )
    finishFile(true)
    finishFolder(false)

    expect(useAppStore.getState().recentlyClosedEditorTabsByWorktree[worktreeId]).toMatchObject([
      { filePath: '/repo/docs/b.ts', relativePath: 'docs/b.ts', language: 'typescript' }
    ])
  } finally {
    useAppStore.setState(before, true)
  }
})
