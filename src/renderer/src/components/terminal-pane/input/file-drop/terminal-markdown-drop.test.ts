// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { writeTerminalDropPathsToCapturedTarget as writeTerminalDropPathsToCapturedTargetFn } from './terminal-drop-path-writer'
import type * as WorkspaceFileDragModule from '@/lib/files/drop/workspace-file-drag'
import type * as WindowsPathAccessModule from '@/lib/files/os-open/windows-path-access'
import type * as TerminalDropShellModule from './terminal-drop-shell'
type TerminalDropPathWriterArgs = Parameters<typeof writeTerminalDropPathsToCapturedTargetFn>[0]
type TerminalDropPathWriterModule = {
  writeTerminalDropPathsToCapturedTarget: typeof writeTerminalDropPathsToCapturedTargetFn
}

const mocks = vi.hoisted(() => ({
  captureEditorFileDropContext: vi.fn(),
  captureEditorFileDropOpen: vi.fn(),
  captureTerminalDropTarget: vi.fn(),
  captureTerminalDropTransportOwner: vi.fn(),
  isWindowsDesktopClient: vi.fn(),
  getConnectionId: vi.fn(),
  getCurrentTerminalDropTransport: vi.fn(),
  readWorkspaceFileDragPaths: vi.fn(),
  readWorkspaceFileDragSource: vi.fn(),
  resolveAgentStagingWorktreePath: vi.fn(),
  resolveInternalTerminalDropPane: vi.fn(),
  resolveTerminalDropTargetShell: vi.fn(),
  openPreview: vi.fn(),
  openFile: vi.fn(),
  openMarkdownPreview: vi.fn(),
  setActiveTabType: vi.fn(),
  deliverNativeTerminalFileDrop: vi.fn(),
  importExternalPathsToRuntime: vi.fn(),
  isWorktreeUsingLocalWslRuntime: vi.fn(),
  canOpenEditorFileDrop: vi.fn(),
  statUserOpenedPath: vi.fn(),
  toastError: vi.fn(),
  writeTerminalDropPathsToCapturedTarget: vi.fn(),
  actualWriteTerminalDropPathsToCapturedTarget: vi.fn(),
  stageClientFilesForAgent: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionId: mocks.getConnectionId
}))
vi.mock('@/lib/files/os-open/windows-path-access', async (importOriginal) => ({
  ...(await importOriginal<typeof WindowsPathAccessModule>()),
  isWindowsDesktopClient: mocks.isWindowsDesktopClient
}))
vi.mock('@/lib/files/drop/workspace-file-drag', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceFileDragModule>()),
  isResolvedWorkspaceFileDragExecutionHost: () => true,
  readWorkspaceFileDragPaths: mocks.readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource: mocks.readWorkspaceFileDragSource
}))
vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: mocks.resolveAgentStagingWorktreePath,
  stageClientFilesForAgent: mocks.stageClientFilesForAgent
}))
vi.mock('@/runtime/files/imports/runtime-file-import-client', () => ({
  importExternalPathsToRuntime: mocks.importExternalPathsToRuntime
}))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      openFile: mocks.openFile,
      openMarkdownPreview: mocks.openMarkdownPreview,
      setActiveTabType: mocks.setActiveTabType
    })
  }
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: mocks.statUserOpenedPath
}))
vi.mock('../terminal-input-activity', () => ({ recordTerminalUserInputForLeaf: vi.fn() }))
vi.mock('../recent-terminal-images', () => ({ recordRecentTerminalImage: vi.fn() }))
vi.mock('./terminal-drop-target', () => ({
  captureTerminalDropTarget: mocks.captureTerminalDropTarget,
  getCurrentTerminalDropTransport: mocks.getCurrentTerminalDropTransport
}))
vi.mock('./terminal-drop-transport-owner', () => ({
  captureTerminalDropTransportOwner: mocks.captureTerminalDropTransportOwner
}))
vi.mock('./terminal-drop-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof TerminalDropShellModule>()),
  resolveTerminalDropTargetShell: mocks.resolveTerminalDropTargetShell
}))
vi.mock('./terminal-drop-path-writer', async (importOriginal) => {
  const actual = await importOriginal<TerminalDropPathWriterModule>()
  mocks.actualWriteTerminalDropPathsToCapturedTarget.mockImplementation(
    actual.writeTerminalDropPathsToCapturedTarget
  )
  return { writeTerminalDropPathsToCapturedTarget: mocks.writeTerminalDropPathsToCapturedTarget }
})
vi.mock('./terminal-drop-pane-resolution', () => ({
  resolveInternalTerminalDropPane: mocks.resolveInternalTerminalDropPane
}))
vi.mock('./terminal-drop-write-failure', () => ({ showTerminalDropWriteFailure: vi.fn() }))
vi.mock('./terminal-drop-internal-rejection-message', () => ({
  getTerminalInternalFileDropRejectionMessage: (_reason: string) => 'Rejected'
}))
vi.mock('./terminal-drop-local-wsl', () => ({
  isWorktreeUsingLocalWslRuntime: mocks.isWorktreeUsingLocalWslRuntime
}))
vi.mock('./terminal-native-file-drop', () => ({
  deliverNativeTerminalFileDrop: mocks.deliverNativeTerminalFileDrop
}))
vi.mock('@/components/editor/file-drop/editor-dropped-file-open', () => ({
  captureEditorFileDropOpen: mocks.captureEditorFileDropOpen
}))
vi.mock('@/components/editor/file-drop/editor-file-drop-ownership', () => ({
  canOpenEditorFileDrop: mocks.canOpenEditorFileDrop,
  captureEditorFileDropContext: mocks.captureEditorFileDropContext,
  showOwnerChangedError: vi.fn()
}))

import { useTerminalPaneFileDropOwner } from './use-terminal-pane-file-drop-owner'
import { captureTerminalMarkdownDrop } from './terminal-markdown-drop'
import { handleInternalTerminalFileDrop } from './terminal-drop-handler'

const sourceContext = {
  fileContext: {
    target: { kind: 'local' as const },
    worktreeId: 'workspace-a',
    worktreePath: 'C:/source',
    expectedExecutionHostId: 'local' as const
  },
  worktreePath: 'C:/source',
  assertCurrent: vi.fn()
}

const destinationOwner = {
  executionHostId: 'local' as const,
  runtimeEnvironmentId: null,
  connectionId: null,
  expectedExecutionHostId: 'local' as const,
  assertCurrent: vi.fn()
}

const terminalTransport = {
  getExecutionHostId: () => 'local',
  getRuntimeEnvironmentId: () => null,
  sendInputAccepted: vi.fn((_data: string): boolean | Promise<boolean> => true)
}
const pane = { id: 1, leafId: 'leaf-a', terminal: { focus: vi.fn() } }
const dropTargetSnapshot = { paneId: 1 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWindowsDesktopClient.mockReturnValue(true)
  sourceContext.assertCurrent.mockReset()
  destinationOwner.assertCurrent.mockReset()
  mocks.captureEditorFileDropContext.mockImplementation((worktreeId: string) => {
    const worktreePath = worktreeId === 'workspace-b' ? 'C:/target' : 'C:/source'
    return {
      ...sourceContext,
      fileContext: { ...sourceContext.fileContext, worktreeId, worktreePath },
      worktreePath
    }
  })
  mocks.captureEditorFileDropOpen.mockReturnValue(mocks.openPreview)
  mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths: [] })
  mocks.readWorkspaceFileDragSource.mockReturnValue({
    workspaceId: 'workspace-a',
    executionHostId: 'local'
  })
  mocks.getConnectionId.mockReturnValue(null)
  mocks.resolveAgentStagingWorktreePath.mockReturnValue('C:/target')
  mocks.resolveInternalTerminalDropPane.mockReturnValue(pane)
  mocks.captureTerminalDropTarget.mockReturnValue(dropTargetSnapshot)
  mocks.captureTerminalDropTransportOwner.mockReturnValue(destinationOwner)
  mocks.getCurrentTerminalDropTransport.mockReturnValue(terminalTransport)
  mocks.resolveTerminalDropTargetShell.mockReturnValue('powershell')
  mocks.writeTerminalDropPathsToCapturedTarget.mockResolvedValue({
    sentAnyPath: true,
    targetCurrent: true,
    pathsWritten: 1
  })
  mocks.openPreview.mockResolvedValue(undefined)
  mocks.stageClientFilesForAgent.mockResolvedValue({ staged: [], skipped: [], failed: [] })
  mocks.deliverNativeTerminalFileDrop.mockResolvedValue(undefined)
  mocks.isWorktreeUsingLocalWslRuntime.mockReturnValue(false)
  mocks.canOpenEditorFileDrop.mockReturnValue(true)
  mocks.statUserOpenedPath.mockImplementation(async (_context: unknown, path: string) => {
    if (path.endsWith('/folder.md')) {
      return { isDirectory: true, escapesWorktree: false }
    }
    if (path.endsWith('/missing.md')) {
      throw new Error('ENOENT')
    }
    return {
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: true,
      escapesWorktree: false
    }
  })
})

describe('captureTerminalMarkdownDrop', () => {
  it('routes recoverable OS paths to the terminal when preparation reports any failure', async () => {
    const originalApi = window.api
    const paths = ['C:/source/first.md', 'C:/source/second.md']
    const prepareDroppedPaths = vi.fn().mockResolvedValue({
      paths,
      failures: [
        {
          target: 'rejected',
          reason: 'temp-copy-failed',
          commonReason: 'copy-failed',
          pathCount: 1,
          byteLength: 9
        }
      ]
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        fs: {
          getPathForFile: (file: File) => `C:/source/${file.name}`,
          prepareDroppedPaths
        }
      }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const managedPane = { id: 1, leafId: '00000000-0000-4000-8000-000000000001', container }
    const manager = { getPanes: () => [managedPane] }
    const paneTransports = new Map([[1, { isConnected: () => true } as never]])
    const mounted = renderHook(() =>
      useTerminalPaneFileDropOwner({
        pane: managedPane as never,
        tabId: 'tab-a',
        worktreeId: 'workspace-b',
        cwd: 'C:/target',
        managerRef: { current: manager } as never,
        paneTransportsRef: { current: paneTransports } as never
      })
    )
    act(() => mounted.result.current(container))
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'isTrusted', { value: true })
    Object.defineProperty(event, 'altKey', { value: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [new File(['first'], 'first.md'), new File(['second'], 'second.md')]
      }
    })
    container.dispatchEvent(event)

    await vi.waitFor(() => expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1))

    expect(prepareDroppedPaths).toHaveBeenCalledWith({
      paths: ['C:/source/first.md', 'C:/source/second.md'],
      consumer: 'agent'
    })
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.openPreview).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()

    mounted.unmount()
    container.remove()
    Object.defineProperty(window, 'api', { configurable: true, value: originalApi })
  })

  it.each([
    { name: 'a .txt path', paths: ['C:/source/first.md', 'C:/source/readme.txt'] },
    { name: 'an .mdx path', paths: ['C:/source/first.md', 'C:/source/readme.mdx'] }
  ])('falls back the complete internal batch when it contains $name', async ({ paths }) => {
    const source = { workspaceId: 'workspace-a', executionHostId: 'local' as const }

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-b',
      source,
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual(paths)
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('falls back when the selected Markdown path is a directory', async () => {
    const paths = ['C:/source/folder.md']
    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(mocks.statUserOpenedPath).toHaveBeenCalledTimes(1)
    expect(result.terminalPaths).toEqual(paths)
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('falls back when the selected Markdown path is not a regular file', async () => {
    const paths = ['C:/source/pipe.md']
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: false,
      isInsideWorkspace: true,
      escapesWorktree: false
    })

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual(paths)
    expect(mocks.statUserOpenedPath).toHaveBeenCalledTimes(1)
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('routes a Markdown path to the terminal and explains when an older host omits proof', async () => {
    const paths = ['C:/source/first.md']
    mocks.statUserOpenedPath.mockResolvedValue({ isDirectory: false, escapesWorktree: false })

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual(paths)
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith(
      expect.stringContaining('Update the workspace host')
    )
  })

  it('cancels a captured drop when the current host rejects its workspace proof as stale', async () => {
    const paths = ['C:/source/first.md']
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale',
      escapesWorktree: false
    })

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual([])
    expect(result.fallbackPaths).toEqual([])
    expect(result.isCurrent()).toBe(false)
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('inserts a path dropped on a floating terminal without attempting a workspace preview', async () => {
    const floatingTerminalId = 'global-floating-terminal'
    const paths = ['C:/source/first.md']
    mocks.captureEditorFileDropContext.mockReturnValue({
      ...sourceContext,
      fileContext: { ...sourceContext.fileContext, worktreeId: floatingTerminalId }
    })

    const result = await captureTerminalMarkdownDrop({
      worktreeId: floatingTerminalId,
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual(paths)
    expect(result.fallbackPaths).toEqual(paths)
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('falls back the complete internal batch when a Markdown stat fails', async () => {
    const paths = ['C:/source/missing.md']
    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(mocks.statUserOpenedPath).toHaveBeenCalledTimes(1)
    expect(result.terminalPaths).toEqual(paths)
    await result.openPreview()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('previews one uppercase internal Markdown file after a workspace-scoped stat', async () => {
    const paths = ['C:/source/first.MD']
    const source = { workspaceId: 'workspace-a', executionHostId: 'local' as const }
    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source,
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(result.terminalPaths).toEqual([])
    expect(mocks.statUserOpenedPath.mock.calls.map(([, path, options]) => [path, options])).toEqual(
      [[paths[0], { requireWorkspaceContainment: true }]]
    )
    await result.openPreview()
    expect(mocks.openPreview).toHaveBeenCalledWith(paths, {
      preclassifiedMarkdownFiles: paths.map((filePath) => ({
        filePath,
        escapesWorktree: false,
        isInsideWorkspace: true
      })),
      onIneligible: expect.any(Function),
      onAccepted: expect.any(Function)
    })
  })

  it('cancels without falling back when the stamped source generation is already stale', async () => {
    sourceContext.assertCurrent.mockImplementation(() => {
      throw new Error('source host changed')
    })
    const paths = ['C:/source/a.md']

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'local' },
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(result.terminalPaths).toEqual([])
    expect(result.isCurrent()).toBe(false)
  })

  it('cancels when source and destination SSH generations differ', async () => {
    const sshSourceContext = {
      ...sourceContext,
      fileContext: {
        ...sourceContext.fileContext,
        expectedExecutionHostId: 'ssh:host-a' as const,
        expectedSshTargetId: 'host-a',
        expectedSshConnectionGeneration: 4
      }
    }
    mocks.captureEditorFileDropContext.mockReturnValue(sshSourceContext)
    const sshDestinationOwner = {
      ...destinationOwner,
      executionHostId: 'ssh:host-a' as const,
      expectedExecutionHostId: 'ssh:host-a' as const,
      expectedSshTargetId: 'host-a',
      expectedSshConnectionGeneration: 5
    }
    const paths = ['C:/source/a.md']

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-a',
      source: { workspaceId: 'workspace-a', executionHostId: 'ssh:host-a' },
      owner: sshDestinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(result.terminalPaths).toEqual([])
    expect(result.isCurrent()).toBe(false)
  })

  it.each([
    {
      name: 'a source on another host',
      source: { workspaceId: 'workspace-a', executionHostId: 'ssh:other-host' }
    },
    { name: 'a missing source stamp', source: undefined }
  ])('rejects mixed Markdown and regular paths for $name', async ({ source }) => {
    const paths = ['C:/source/private.md', 'C:/source/secret.txt']
    mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths })
    mocks.readWorkspaceFileDragSource.mockReturnValue(source)

    const result = await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane resolution is mocked and never reads the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the transport map.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-b',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: true
    })

    expect(result).toEqual({ status: 'rejected', reason: 'source-host-mismatch' })
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Rejected')
  })

  it('cancels before fallback when the source turns stale after workspace proof', async () => {
    const paths = ['C:/source/first.md']
    let sourceStale = false
    sourceContext.assertCurrent.mockImplementation(() => {
      if (sourceStale) {
        throw new Error('source host changed')
      }
    })
    mocks.readWorkspaceFileDragPaths.mockReturnValue({
      status: 'accepted',
      pathCount: 1,
      originalPathCount: 1,
      paths
    })
    mocks.statUserOpenedPath.mockImplementation(async () => {
      sourceStale = true
      return {
        isDirectory: false,
        isFile: true,
        isInsideWorkspace: true,
        escapesWorktree: false
      }
    })

    const result = await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane resolution is mocked and never reads the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the transport map.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-a',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: true
    })

    expect(result).toEqual({ status: 'cancelled', reason: 'target-stale', pathCount: 0 })
    expect(mocks.statUserOpenedPath.mock.calls.map(([, path]) => path)).toEqual(paths)
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })
  it('keeps an ineligible multi-path Markdown selection on the ordinary terminal path', async () => {
    const paths = ['C:/source/a.md', 'C:/source/b.txt', 'C:/source/c.txt']
    const ptyWrites: string[] = []
    terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
      ptyWrites.push(data)
      return Promise.resolve(true)
    })
    mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
      async (args: TerminalDropPathWriterArgs) =>
        mocks.actualWriteTerminalDropPathsToCapturedTarget(args)
    )
    mocks.readWorkspaceFileDragPaths.mockReturnValue({
      status: 'accepted',
      pathCount: paths.length,
      originalPathCount: paths.length,
      paths
    })

    const result = await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane resolution is mocked and never reads the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the transport map.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-b',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: true
    })

    expect(result).toEqual({ status: 'pasted', pathCount: paths.length })
    expect(ptyWrites).toHaveLength(paths.length)
    expect(
      ptyWrites.map((write) => paths.find((path) => write.includes(path.split('/').at(-1)!)))
    ).toEqual(paths)
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('skips a deferred terminal dispatch when Markdown ownership changes before the writer callback', async () => {
    const ptyWrites: string[] = []
    terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
      ptyWrites.push(data)
      return Promise.resolve(true)
    })
    let sourceCurrent = true
    let freshnessChecks = 0
    const isCurrent = () => {
      freshnessChecks += 1
      if (freshnessChecks === 1) {
        queueMicrotask(() => {
          sourceCurrent = false
          queueMicrotask(() => {
            sourceCurrent = true
          })
        })
      }
      return sourceCurrent
    }
    const result = await mocks.actualWriteTerminalDropPathsToCapturedTarget({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked target lookup does not inspect manager internals.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked writer transport only reads the entry for pane 1.
      paneTransports: new Map([[1, terminalTransport as never]]),
      paths: ['C:/source/private.txt'],
      targetShell: 'windows',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test target snapshot is consumed only by the mocked transport lookup.
      dropTarget: dropTargetSnapshot as never,
      isCurrent
    })

    expect(sourceCurrent).toBe(true)
    expect(ptyWrites).toHaveLength(0)
    expect(terminalTransport.sendInputAccepted).not.toHaveBeenCalled()
    expect(result).toEqual({
      sentAnyPath: false,
      targetCurrent: true,
      pathsWritten: 0,
      failureReason: 'target-stale'
    })
  })
  it.each([
    { paths: ['C:/source/readme.md', 'C:/source/readme.txt'] },
    { paths: ['C:/source/readme.md', 'C:/source/readme.mdx'] }
  ])('writes a mixed internal batch to the terminal in original order', async ({ paths }) => {
    mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths })

    await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane resolution is mocked and never reads the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the transport map.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-b',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: true
    })

    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual(paths)
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })
})
