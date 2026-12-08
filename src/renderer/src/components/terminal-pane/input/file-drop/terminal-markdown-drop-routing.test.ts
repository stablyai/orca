// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { writeTerminalDropPathsToCapturedTarget as writeTerminalDropPathsToCapturedTargetFn } from './terminal-drop-path-writer'
import type { EditorFileDropOpenOptions } from '@/components/editor/file-drop/editor-file-drop-routing'
import type * as WorkspaceFileDragModule from '@/lib/files/drop/workspace-file-drag'
import type * as TerminalDropShellModule from './terminal-drop-shell'
import type * as TerminalNativeFileDropModule from './terminal-native-file-drop'
type TerminalDropPathWriterArgs = Parameters<typeof writeTerminalDropPathsToCapturedTargetFn>[0]
type TerminalDropPathWriterModule = {
  writeTerminalDropPathsToCapturedTarget: typeof writeTerminalDropPathsToCapturedTargetFn
}

const mocks = vi.hoisted(() => ({
  captureEditorFileDropContext: vi.fn(),
  captureEditorFileDropOpen: vi.fn(),
  captureTerminalDropTarget: vi.fn(),
  captureTerminalDropTransportOwner: vi.fn(),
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

import { handleInternalTerminalFileDrop } from './terminal-drop-handler'
import { handleNativeTerminalFileDrop } from './terminal-native-file-drop-destination'
import { openEditorFileDropPaths } from '@/components/editor/file-drop/editor-file-drop-path-opening'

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

function remoteMarkdownContext() {
  return {
    ...sourceContext,
    fileContext: {
      ...sourceContext.fileContext,
      target: { kind: 'environment' as const, environmentId: 'runtime-a' }
    },
    worktreePath: 'C:/target'
  }
}

function importedResult(sourcePath: string, destPath: string, kind: 'file' | 'directory' = 'file') {
  return { sourcePath, status: 'imported' as const, destPath, kind, renamed: false }
}

function useRemoteTerminalOwner() {
  mocks.captureTerminalDropTransportOwner.mockReturnValue({
    ...destinationOwner,
    runtimeEnvironmentId: 'runtime-a'
  })
}

const terminalTransport = {
  getExecutionHostId: () => 'local',
  getRuntimeEnvironmentId: () => null,
  sendInputAccepted: vi.fn((_data: string): boolean | Promise<boolean> => true)
}
const pane = { id: 1, leafId: 'leaf-a', terminal: { focus: vi.fn() } }
const dropTargetSnapshot = { paneId: 1 }

function routeEditorOpenThroughPathOpener(
  context: Parameters<typeof openEditorFileDropPaths>[0]
): void {
  mocks.captureEditorFileDropOpen.mockImplementation(
    (
      destination: Parameters<typeof openEditorFileDropPaths>[1],
      source?: unknown,
      capturedSource?: Parameters<typeof openEditorFileDropPaths>[0]
    ) =>
      async (paths: readonly string[], options?: EditorFileDropOpenOptions) =>
        openEditorFileDropPaths(context, destination, {
          paths,
          clientLocalPaths: source === undefined,
          isCurrent: destination.markdownPreview?.isCurrent ?? (() => true),
          preclassifiedMarkdownFiles: options?.preclassifiedMarkdownFiles,
          onIneligible: options?.onIneligible,
          sourceContext: capturedSource
        })
  )
}

function nativeDropArgs(paths: string[], altKey = true) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the manager.
    manager: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and only reads pane 1.
    paneTransports: new Map([[1, terminalTransport as never]]),
    worktreeId: 'workspace-b',
    tabId: 'tab-a',
    cwd: 'C:/target',
    pane: { id: 1, leafId: 'leaf-a' },
    paths,
    altKey,
    isPaneCurrent: () => true
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  sourceContext.assertCurrent.mockReset()
  destinationOwner.assertCurrent.mockReset()
  mocks.captureEditorFileDropContext.mockReturnValue(sourceContext)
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
    return { isDirectory: false, isFile: true, escapesWorktree: false }
  })
})

describe('terminal Markdown drop routing', () => {
  it.each([
    { name: '.txt file', paths: ['C:/source/readme.md', 'C:/source/readme.txt'] },
    { name: '.mdx file', paths: ['C:/source/readme.md', 'C:/source/readme.mdx'] },
    { name: 'directory named .md', paths: ['C:/source/readme.md', 'C:/source/folder.md'] },
    { name: 'failed stat', paths: ['C:/source/readme.md', 'C:/source/missing.md'] }
  ])('delivers the complete native batch when it contains a $name', async ({ paths }) => {
    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('keeps a native no-Alt drop on the terminal path', async () => {
    const paths = ['C:/source/readme.md', 'C:/source/readme.txt']
    await handleNativeTerminalFileDrop(nativeDropArgs(paths, false))

    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
    expect(mocks.captureEditorFileDropOpen).not.toHaveBeenCalled()
  })

  it('previews a native uppercase Markdown batch in order after validating every path', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.statUserOpenedPath.mock.calls.map(([, path]) => path)).toEqual(paths)
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
    expect(mocks.openPreview).toHaveBeenCalledWith(paths, {
      onIneligible: expect.any(Function)
    })
  })

  it('delivers all original native paths when preview preparation reports ineligible', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']
    mocks.openPreview.mockImplementation(async (_paths, options) => {
      options?.onIneligible?.({ kind: 'source-paths', paths, isCurrent: () => true })
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
  })

  it('opens all uppercase local Markdown paths in order after their stats pass', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']

    await openEditorFileDropPaths(
      sourceContext,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent: () => true
        }
      },
      { paths, clientLocalPaths: true, isCurrent: () => true }
    )

    expect(mocks.statUserOpenedPath.mock.calls.map(([, path]) => path)).toEqual(paths)
    expect(mocks.openMarkdownPreview.mock.calls.map(([file]) => file.filePath)).toEqual(paths)
  })

  it.each([
    { name: 'fails', directory: false },
    { name: 'finds a directory', directory: true }
  ])(
    'reports an ineligible local preview batch when the second stat $name',
    async ({ directory }) => {
      const paths = ['C:/source/first.MD', 'C:/source/second.MD']
      let statCount = 0
      mocks.statUserOpenedPath.mockImplementation(async () => {
        statCount += 1
        if (statCount === 2 && !directory) {
          throw new Error('ENOENT')
        }
        return {
          isDirectory: statCount === 2,
          isFile: statCount !== 2,
          escapesWorktree: false
        }
      })
      const onIneligible = vi.fn()

      await openEditorFileDropPaths(
        sourceContext,
        {
          worktreeId: 'workspace-b',
          markdownPreview: {
            runtimeEnvironmentId: null,
            expectedExecutionHostId: 'local',
            isCurrent: () => true
          }
        },
        { paths, clientLocalPaths: true, isCurrent: () => true, onIneligible }
      )

      expect(mocks.statUserOpenedPath.mock.calls.map(([, path]) => path)).toEqual(paths)
      expect(onIneligible).toHaveBeenCalledTimes(1)
      expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    }
  )

  it('does not preview a partial remote import batch', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']
    const remoteContext = {
      ...sourceContext,
      fileContext: { ...sourceContext.fileContext, connectionId: 'ssh-connection' },
      worktreePath: 'C:/target'
    }
    mocks.importExternalPathsToRuntime.mockResolvedValue({
      results: [
        {
          sourcePath: paths[0],
          status: 'imported',
          destPath: 'C:/target/.orca/drops/first.MD',
          kind: 'file',
          renamed: false
        },
        { sourcePath: paths[1], status: 'failed', reason: 'permission-denied' }
      ]
    })
    const onIneligible = vi.fn()

    await openEditorFileDropPaths(
      remoteContext,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent: () => true
        }
      },
      { paths, clientLocalPaths: true, isCurrent: () => true, onIneligible }
    )

    expect(mocks.importExternalPathsToRuntime).toHaveBeenCalledTimes(1)
    expect(onIneligible).toHaveBeenCalledTimes(1)
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('pastes only already-imported results once after a partial remote Markdown import', async () => {
    const paths = [
      'C:/source/first.md',
      'C:/source/removed.md',
      'C:/source/third.md',
      'C:/source/folder.md'
    ]
    const results = [
      importedResult(paths[0]!, 'C:\\target\\.orca\\drops\\first.md'),
      { sourcePath: paths[1], status: 'failed' as const, reason: 'permission-denied' },
      importedResult(paths[2]!, 'C:\\target\\.orca\\drops\\third.md'),
      importedResult(paths[3]!, 'C:\\target\\.orca\\drops\\folder.md', 'directory')
    ]
    const remoteContext = remoteMarkdownContext()
    useRemoteTerminalOwner()
    mocks.importExternalPathsToRuntime.mockResolvedValue({ results })
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      escapesWorktree: false
    })
    routeEditorOpenThroughPathOpener(remoteContext)
    const actualNativeDrop = await vi.importActual<typeof TerminalNativeFileDropModule>(
      './terminal-native-file-drop'
    )
    mocks.deliverNativeTerminalFileDrop.mockImplementation((args) =>
      actualNativeDrop.deliverNativeTerminalFileDrop(args)
    )

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.importExternalPathsToRuntime).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.stageClientFilesForAgent).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0]).toMatchObject({
      dataPaths: [],
      alreadyImportedResults: results
    })
    expect(mocks.writeTerminalDropPathsToCapturedTarget).toHaveBeenCalledTimes(1)
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([
      'C:\\target\\.orca\\drops\\first.md',
      'C:\\target\\.orca\\drops\\third.md',
      'C:\\target\\.orca\\drops\\folder.md'
    ])
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('reports an ambiguous remote upload failure without retrying paths through the terminal', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']
    const remoteContext = remoteMarkdownContext()
    useRemoteTerminalOwner()
    mocks.importExternalPathsToRuntime.mockRejectedValue(new Error('ambiguous import result'))
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      escapesWorktree: false
    })
    routeEditorOpenThroughPathOpener(remoteContext)

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.importExternalPathsToRuntime).toHaveBeenCalledTimes(1)
    expect(mocks.stageClientFilesForAgent).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Failed to upload dropped files.')
  })

  it('reports a preview publication failure without pasting a second terminal fallback', async () => {
    const paths = ['C:/source/first.MD', 'C:/source/second.MD']
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      escapesWorktree: false
    })
    mocks.openMarkdownPreview
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('preview publication failed')
      })
    routeEditorOpenThroughPathOpener(sourceContext)

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(2)
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('Could not open'))
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
  })

  it('cancels a native batch when the owner goes stale during a rejected stat', async () => {
    let stale = false
    destinationOwner.assertCurrent.mockImplementation(() => {
      if (stale) {
        throw new Error('owner changed')
      }
    })
    mocks.statUserOpenedPath.mockImplementation(async () => {
      stale = true
      throw new Error('ENOENT')
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(['C:/source/missing.md']))

    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('keeps ordinary multi-path drops working without a Markdown freshness callback', async () => {
    const ptyWrites: string[] = []
    terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
      ptyWrites.push(data)
      return Promise.resolve(true)
    })
    mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
      async (args: TerminalDropPathWriterArgs) => {
        return mocks.actualWriteTerminalDropPathsToCapturedTarget(args)
      }
    )
    const paths = ['C:/source/readme.txt', 'C:/source/data.json']
    mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths })

    const result = await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane resolution is mocked and never reads the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the transport map.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-b',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: false
    })

    expect(result).toEqual({ status: 'pasted', pathCount: 2 })
    expect(ptyWrites).toHaveLength(2)
    expect(ptyWrites[0]).toContain('readme.txt')
    expect(ptyWrites[1]).toContain('data.json')
  })
})
