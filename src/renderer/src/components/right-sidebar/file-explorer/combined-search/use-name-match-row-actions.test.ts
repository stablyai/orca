// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useNameMatchRowActions } from './use-name-match-row-actions'

const folder = vi.hoisted(() => ({ hostId: 'runtime:one' }))

vi.mock('@/lib/workspace/ownership/folder-workspace-runtime-owner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSelectedFolderTwinHostId: () => folder.hostId
}))

function renderActions() {
  const noop = vi.fn()
  return renderHook(() =>
    useNameMatchRowActions({
      activeWorktreeId: 'folder:shared',
      searchActive: false,
      clearSearch: noop,
      pathOwner: { kind: 'local' } as never,
      displayRootPath: '/repo',
      connectionId: null,
      runtimeDownloadContext: null,
      deleteShortcutLabel: '',
      canOpenInOrcaBrowser: () => false,
      openNode: noop,
      pinNode: noop,
      startNewInTree: noop,
      startRenameInTree: noop,
      duplicate: noop,
      requestDelete: noop
    })
  )
}

beforeEach(() => {
  folder.hostId = 'runtime:one'
  useAppStore.setState({ pendingExplorerReveal: null })
})

describe('useNameMatchRowActions', () => {
  it('drops a pending folder reveal when the folder twin switches hosts', () => {
    const key = 'folder:shared'
    useAppStore.setState({ expandedDirs: { [key]: new Set(['/repo/a']) } })
    const hook = renderActions()
    act(() => hook.result.current.revealFolder('/repo/a/b/empty'))
    hook.rerender()
    expect(useAppStore.getState().pendingExplorerReveal?.filePath).toBe('/repo/a/b/empty')

    useAppStore.setState({
      expandedDirs: { [key]: new Set(['/repo/a', '/repo/a/b', '/repo/other']) }
    })
    folder.hostId = 'runtime:two'
    hook.rerender()

    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect(useAppStore.getState().expandedDirs[key]).toEqual(new Set(['/repo/a', '/repo/other']))
  })
})
