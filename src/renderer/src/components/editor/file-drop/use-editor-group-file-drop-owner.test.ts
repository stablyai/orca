// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useEditorGroupFileDropOwner } from './use-editor-group-file-drop-owner'

const drop = vi.hoisted(() => ({
  paths: ['/repo/report.html'] as string[],
  source: { executionHostId: 'local', workspaceId: 'wt-1' } as {
    executionHostId: string
    workspaceId: string
  },
  ownerCurrent: true,
  preview: vi.fn(),
  stat: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: drop.toastError } }))
vi.mock('@/lib/files/drop/use-os-file-drop-owner', () => ({
  createOsFileDropSequence: () => ({ deliveryTail: Promise.resolve() }),
  useOsFileDropOwner: () => () => {}
}))
vi.mock('@/lib/files/drop/workspace-file-drag', () => ({
  hasWorkspaceFileDragType: () => true,
  readWorkspaceFileDragPaths: () => ({ status: 'accepted', paths: drop.paths }),
  readWorkspaceFileDragSource: () => drop.source,
  getWorkspaceFileDragRejectionMessage: () => 'rejected',
  isResolvedWorkspaceFileDragExecutionHost: () => true
}))
vi.mock('../../right-sidebar/file-explorer/navigation/file-explorer-operation-owner', () => ({
  getFileExplorerOperationOwner: () => ({ kind: 'local' }),
  captureFileExplorerOperationGuard: () => ({
    route: { target: { kind: 'local' }, expectedExecutionHostId: 'local' },
    assertCurrent: () => {
      if (!drop.ownerCurrent) {
        throw new Error('owner changed')
      }
    }
  })
}))
vi.mock('../../right-sidebar/file-explorer/mutations/file-explorer-html-preview-open', () => ({
  openFileExplorerHtmlPreviewDrops: drop.preview
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: drop.stat
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => null
}))

function setGroups(groupIds: string[]): void {
  useAppStore.setState({
    groupsByWorktree: {
      'wt-1': groupIds.map((id) => ({ id, worktreeId: 'wt-1', tabOrder: [] }))
    }
  } as never)
}

function dropOn(groupId: string): void {
  const { result } = renderHook(() => useEditorGroupFileDropOwner({ worktreeId: 'wt-1', groupId }))
  const root = document.createElement('div')
  act(() => result.current(root))
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: [], dropEffect: 'none' } })
  root.dispatchEvent(event)
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  setGroups(['g1', 'g2'])
  drop.paths = ['/repo/report.html']
  drop.source = { executionHostId: 'local', workspaceId: 'wt-1' }
  drop.ownerCurrent = true
  drop.preview.mockImplementation(() => [])
  drop.stat.mockResolvedValue({ isDirectory: false })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('useEditorGroupFileDropOwner HTML preview drops', () => {
  it('previews File Explorer rows in the pane they were dropped on', async () => {
    dropOn('g2')
    await settle()
    expect(drop.preview).toHaveBeenCalledWith(
      'wt-1',
      'g2',
      ['/repo/report.html'],
      expect.any(Function)
    )
  })

  it('does not preview a drop whose pane closed before it was delivered', async () => {
    dropOn('g2')
    setGroups(['g1'])
    await settle()
    expect(drop.preview).not.toHaveBeenCalled()
  })

  it('does not preview a drop from another host', async () => {
    drop.source = { executionHostId: 'ssh:other', workspaceId: 'wt-1' }
    dropOn('g2')
    await settle()
    expect(drop.preview).not.toHaveBeenCalled()
    expect(drop.toastError).toHaveBeenCalledTimes(1)
  })

  it('does not preview a drop whose workspace owner changed', async () => {
    dropOn('g2')
    drop.ownerCurrent = false
    await settle()
    expect(drop.preview).not.toHaveBeenCalled()
  })

  it('checks the destination again before a late source fallback opens', async () => {
    let openSource: (paths: readonly string[]) => void = () => {}
    drop.preview.mockImplementation((_w, _g, _paths, fallback) => {
      openSource = fallback
      return []
    })
    dropOn('g2')
    await settle()
    setGroups(['g1'])
    openSource(['/repo/report.html'])
    await settle()
    expect(drop.stat).not.toHaveBeenCalled()
    setGroups(['g1', 'g2'])
    openSource(['/repo/report.html'])
    await settle()
    expect(drop.stat).toHaveBeenCalledTimes(1)
  })
})
