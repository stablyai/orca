import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { isSameEditorFilePath } from './editor-file-ids'

describe('Windows editor file path deduplication', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            id: 'repo-1::C:/repo',
            repoId: 'repo-1',
            path: 'C:/repo',
            hostId: 'local'
          })
        ]
      }
    })
  })

  it('reuses an open Windows tab regardless of slash separator or drive casing', () => {
    const store = useAppStore.getState()
    const worktreeId = 'repo-1::C:/repo'

    const firstId = store.openFile({
      filePath: 'C:\\repo\\core\\Greeter.java',
      relativePath: 'core/Greeter.java',
      worktreeId,
      language: 'java',
      mode: 'edit'
    })
    const secondId = useAppStore.getState().openFile(
      {
        filePath: 'C:/repo/core/Greeter.java',
        relativePath: 'core/Greeter.java',
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'java',
        mode: 'edit'
      },
      { preview: true, suppressActiveRuntimeFallback: true }
    )

    expect(secondId).toBe(firstId)
    expect(useAppStore.getState().openFiles).toHaveLength(1)
    expect(useAppStore.getState().openFiles[0].id).toBe('C:\\repo\\core\\Greeter.java')
    expect(isSameEditorFilePath('C:\\repo\\core\\Greeter.java', 'c:/repo/core/Greeter.java')).toBe(
      true
    )
    expect(isSameEditorFilePath('/repo/a\\b.txt', '/repo/a/b.txt')).toBe(false)
  })
})
