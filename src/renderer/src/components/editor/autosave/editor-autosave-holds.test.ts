import { afterEach, describe, expect, it, vi } from 'vitest'
import { joinGitFilePath } from '@/lib/path'
import { createEditorStore, stubEditorWindow } from './editor-autosave-controller-test-fixture'
import {
  createAutoSaveHolds,
  editorFileHoldKey,
  pathMutationHoldKeys
} from './editor-autosave-holds'
import { editorPhysicalFileKey } from '../model-lifetime/identity/editor-physical-file-key'

const wslRoot = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`

describe('pathMutationHoldKeys', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'a WSL name with a reserved character', root: wslRoot, gitPath: 'docs/what?.md' },
    { name: 'a WSL name with no reserved character', root: wslRoot, gitPath: 'docs/plain.md' },
    { name: 'a native name with a colon', root: '/home/u/repo', gitPath: 'docs/a:b.md' }
  ])('holds the physical file of $name for views in other workspaces', ({ root, gitPath }) => {
    const state = createEditorStore().getState()
    const physicalKey = editorPhysicalFileKey(
      state,
      { worktreeId: 'wt-1' },
      joinGitFilePath(root, gitPath)
    )

    expect(physicalKey).not.toBeNull()
    expect(
      pathMutationHoldKeys(state, { worktreeId: 'wt-1', worktreePath: root, relativePath: gitPath })
    ).toContain(physicalKey)
  })

  it('finds and holds the dirty tab Source Control opened at the share name', () => {
    stubEditorWindow()
    const store = createEditorStore()
    const open = (gitPath: string): string => {
      const filePath = joinGitFilePath(wslRoot, gitPath)
      store.getState().openFile({
        filePath,
        relativePath: gitPath,
        worktreeId: 'wt-1',
        language: 'markdown',
        mode: 'edit'
      })
      store.getState().markFileDirty(filePath, true)
      return filePath
    }
    const heldPath = open('docs/what?.md')
    const otherPath = open('docs/what!.md')
    const state = store.getState()
    const fileAt = (filePath: string) => state.openFiles.find((file) => file.filePath === filePath)!
    const keys = pathMutationHoldKeys(state, {
      worktreeId: 'wt-1',
      worktreePath: wslRoot,
      relativePath: 'docs/what?.md'
    })

    expect(keys.has(editorFileHoldKey(state, fileAt(heldPath)))).toBe(true)
    expect(keys.has(editorFileHoldKey(state, fileAt(otherPath)))).toBe(false)
    const holds = createAutoSaveHolds(
      () => state,
      () => {}
    )
    const release = holds.hold(keys)
    expect(holds.isHeld(state, fileAt(heldPath))).toBe(true)
    expect(holds.isHeld(state, fileAt(otherPath))).toBe(false)
    release()
    holds.dispose()
  })
})
