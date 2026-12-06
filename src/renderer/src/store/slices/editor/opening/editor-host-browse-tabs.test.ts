import type { StoreApi } from 'zustand/vanilla'
import { describe, expect, it } from 'vitest'
import { createEditorStore } from '../editor-slice-test-harness'
import type { AppState } from '../../../types'

describe('Explorer Host mode tabs', () => {
  const HOST_PATH = '/home/user/.bashrc'
  const openHostTab = (store: StoreApi<AppState>): void => {
    store.getState().openFile(
      {
        filePath: HOST_PATH,
        relativePath: HOST_PATH,
        worktreeId: 'wt-1',
        language: 'shell',
        mode: 'edit',
        readOnly: true,
        hostBrowse: true,
        runtimeEnvironmentId: null
      },
      { preview: true, forceContentReload: true, suppressActiveRuntimeFallback: true }
    )
  }
  const openWritable = (store: StoreApi<AppState>): void => {
    store.getState().openFile({
      filePath: HOST_PATH,
      relativePath: HOST_PATH,
      worktreeId: 'wt-1',
      language: 'shell',
      mode: 'edit',
      runtimeEnvironmentId: null
    })
  }

  it('only focuses an existing View Log tab without ending its live tail', () => {
    const store = createEditorStore()
    store.getState().openFile(
      {
        filePath: HOST_PATH,
        relativePath: HOST_PATH,
        worktreeId: 'wt-1',
        language: 'shell',
        mode: 'edit',
        readOnly: true,
        liveTail: true,
        runtimeEnvironmentId: null
      },
      { preview: false, forceContentReload: true, suppressActiveRuntimeFallback: true }
    )

    openHostTab(store)

    expect(store.getState().openFiles).toHaveLength(1)
    expect(store.getState().openFiles[0]).toEqual(
      expect.objectContaining({ readOnly: true, liveTail: true })
    )
    expect(store.getState().openFiles[0]?.hostBrowse).toBeUndefined()
  })

  it('drops the Host marker and captures owner provenance once opened writable', () => {
    const store = createEditorStore()
    openHostTab(store)
    expect(
      store.getState().openFiles[0]?.operationProvenance,
      'read-only Host tab carries no provenance'
    ).toBeUndefined()

    openWritable(store)

    const tab = store.getState().openFiles[0]
    expect(tab?.readOnly, 'tab is writable once reopened for edit').toBeUndefined()
    expect(tab?.hostBrowse, 'Host marker is dropped once opened writable').toBeUndefined()
    expect(
      tab?.operationProvenance,
      'provenance captured on the read-only -> writable transition'
    ).toBeDefined()
  })
})
