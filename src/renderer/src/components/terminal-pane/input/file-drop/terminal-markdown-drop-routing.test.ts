// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { writeTerminalDropPathsToCapturedTarget as writeTerminalDropPathsToCapturedTargetFn } from './terminal-drop-path-writer'
import type { EditorFileDropOpenOptions } from '@/components/editor/file-drop/editor-file-drop-routing'
import type * as WorkspaceFileDragModule from '@/lib/files/drop/workspace-file-drag'
import type * as WindowsPathAccessModule from '@/lib/files/os-open/windows-path-access'
import type * as TerminalDropShellModule from './terminal-drop-shell'
import type * as NativeTerminalFileDropModule from './terminal-native-file-drop'
type TerminalDropPathWriterArgs = Parameters<typeof writeTerminalDropPathsToCapturedTargetFn>[0]
type TerminalDropPathWriterModule = {
  writeTerminalDropPathsToCapturedTarget: typeof writeTerminalDropPathsToCapturedTargetFn
}
type NativeTerminalFileDropArgs = Parameters<
  typeof NativeTerminalFileDropModule.deliverNativeTerminalFileDrop
>[0]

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
  actualDeliverNativeTerminalFileDrop: vi.fn(),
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
vi.mock('./terminal-native-file-drop', async (importOriginal) => {
  const actual = await importOriginal<typeof NativeTerminalFileDropModule>()
  mocks.actualDeliverNativeTerminalFileDrop.mockImplementation(actual.deliverNativeTerminalFileDrop)
  return { deliverNativeTerminalFileDrop: mocks.deliverNativeTerminalFileDrop }
})
vi.mock('@/components/editor/file-drop/editor-dropped-file-open', () => ({
  captureEditorFileDropOpen: mocks.captureEditorFileDropOpen
}))
vi.mock('@/components/editor/file-drop/editor-file-drop-ownership', () => ({
  canOpenEditorFileDrop: mocks.canOpenEditorFileDrop,
  captureEditorFileDropContext: mocks.captureEditorFileDropContext,
  showOwnerChangedError: vi.fn()
}))

import { handleInternalTerminalFileDrop } from './terminal-drop-handler'
import {
  captureNativeTerminalFileDrop,
  handleNativeTerminalFileDrop
} from './terminal-native-file-drop-destination'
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
          onAccepted: options?.onAccepted,
          onIneligible: options?.onIneligible,
          sourceContext: capturedSource
        })
  )
}

function nativeDropArgs(paths: string[], altKey = true) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and never reads the manager.
    manager: { getPanes: () => [pane] } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: destination lookup is mocked and only reads pane 1.
    paneTransports: new Map([[1, terminalTransport as never]]),
    worktreeId: 'workspace-b',
    tabId: 'tab-a',
    cwd: 'C:/target',
    pane: { id: 1, leafId: 'leaf-a' },
    paths,
    altKey,
    originalSelectionCount: paths.length,
    originalClientPath: paths.length === 1 ? paths[0] : undefined,
    isPaneCurrent: () => true
  }
}

function useActualNativeDelivery(ptyWrites: string[]): void {
  mocks.deliverNativeTerminalFileDrop.mockImplementation((args: NativeTerminalFileDropArgs) =>
    mocks.actualDeliverNativeTerminalFileDrop(args)
  )
  mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
    (args: TerminalDropPathWriterArgs) => mocks.actualWriteTerminalDropPathsToCapturedTarget(args)
  )
  terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
    ptyWrites.push(data)
    return Promise.resolve(true)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWindowsDesktopClient.mockReturnValue(true)
  sourceContext.assertCurrent.mockReset()
  destinationOwner.assertCurrent.mockReset()
  mocks.captureEditorFileDropContext.mockImplementation((worktreeId: string) => ({
    ...sourceContext,
    fileContext: {
      ...sourceContext.fileContext,
      worktreeId,
      worktreePath: 'C:/target'
    },
    worktreePath: 'C:/target'
  }))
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

  it('inserts a native Alt-dropped Markdown path when running outside Windows desktop', async () => {
    const paths = ['C:/source/readme.md']
    mocks.isWindowsDesktopClient.mockReturnValue(false)

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.captureEditorFileDropOpen).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
  })

  it('inserts an internal Alt-dropped Markdown path when running outside Windows desktop', async () => {
    const path = 'C:/source/readme.md'
    mocks.isWindowsDesktopClient.mockReturnValue(false)
    mocks.readWorkspaceFileDragPaths.mockReturnValue({
      status: 'accepted',
      byteLength: 1,
      pathCount: 1,
      originalPathCount: 1,
      paths: [path]
    })

    const result = await handleInternalTerminalFileDrop({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane lookup is mocked and does not inspect the manager.
      manager: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane lookup is mocked and only reads pane 1.
      paneTransports: new Map([[1, terminalTransport as never]]),
      worktreeId: 'workspace-a',
      tabId: 'tab-a',
      cwd: 'C:/target',
      dataTransfer: { getData: () => '' },
      altKey: true
    })

    expect(result).toEqual({ status: 'pasted', pathCount: 1 })
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([path])
  })

  it('previews one native uppercase Markdown file after positive workspace proof', async () => {
    const paths = ['C:/source/readme.MD']

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.statUserOpenedPath).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'workspace-b' }),
      paths[0],
      { requireWorkspaceContainment: true }
    )
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
    expect(mocks.openPreview).toHaveBeenCalledWith(paths, {
      onIneligible: expect.any(Function),
      onAccepted: expect.any(Function)
    })
  })

  it('delivers the original native path once when preview preflight reports ineligible', async () => {
    const paths = ['C:/source/readme.MD']
    mocks.openPreview.mockImplementation(async (_paths, options) => {
      options?.onIneligible?.({ kind: 'source-paths', paths, isCurrent: () => true })
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
  })

  it('pastes the prepared path once when workspace proof rejects the Markdown preview', async () => {
    const originalPath = 'C:/probe/readme.md'
    const preparedPath = 'C:/prepared/readme.md'
    const ptyWrites: string[] = []
    useActualNativeDelivery(ptyWrites)
    mocks.statUserOpenedPath.mockResolvedValue({ isDirectory: true, escapesWorktree: false })

    await captureNativeTerminalFileDrop(nativeDropArgs([originalPath]))([preparedPath])

    expect(mocks.statUserOpenedPath).toHaveBeenCalledWith(expect.anything(), originalPath, {
      requireWorkspaceContainment: true
    })
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual([preparedPath])
    expect(ptyWrites).toHaveLength(1)
    expect(ptyWrites[0]).toContain('prepared')
    expect(ptyWrites[0]).not.toContain('probe')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('uses the prepared fallback path when editor preflight rejects the original probe path', async () => {
    const originalPath = 'C:/probe/readme.md'
    const preparedPath = 'C:/prepared/readme.md'
    const ptyWrites: string[] = []
    useActualNativeDelivery(ptyWrites)
    mocks.openPreview.mockImplementationOnce(async (_paths, options) => {
      options?.onIneligible?.({
        kind: 'source-paths',
        paths: [originalPath],
        isCurrent: () => true
      })
    })

    await captureNativeTerminalFileDrop(nativeDropArgs([originalPath]))([preparedPath])

    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual([preparedPath])
    expect(ptyWrites).toHaveLength(1)
    expect(ptyWrites[0]).toContain('prepared')
    expect(ptyWrites[0]).not.toContain('probe')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('does not refuse an accepted preview through the editor test adapter', async () => {
    const path = 'C:/source/readme.md'
    const context = {
      ...sourceContext,
      fileContext: {
        ...sourceContext.fileContext,
        worktreeId: 'workspace-b',
        worktreePath: 'C:/target'
      },
      worktreePath: 'C:/target'
    }
    routeEditorOpenThroughPathOpener(context)
    mocks.openMarkdownPreview.mockReturnValue(true)

    await handleNativeTerminalFileDrop(nativeDropArgs([path]))

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('pastes only already-imported paths from partial preview staging', async () => {
    const ptyWrites: string[] = []
    useActualNativeDelivery(ptyWrites)
    const partialResults = [
      {
        sourcePath: 'C:/probe/readme.md',
        status: 'imported',
        destPath: 'C:/target/.orca/drops/readme.md',
        kind: 'file',
        renamed: false
      },
      { sourcePath: 'C:/probe/notes.md', status: 'failed', reason: 'source changed' }
    ] as const
    mocks.openPreview.mockImplementationOnce(async (_paths, options) => {
      options?.onIneligible?.({
        kind: 'staged-runtime-paths',
        results: partialResults,
        isCurrent: () => true
      })
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(['C:/probe/readme.md']))

    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].alreadyImportedResults).toEqual(
      partialResults
    )
    expect(mocks.stageClientFilesForAgent).not.toHaveBeenCalled()
    expect(ptyWrites).toHaveLength(1)
    expect(ptyWrites[0]).toContain('readme.md')
  })

  it('does not paste after workspace ownership changes during native WSL staging', async () => {
    const ptyWrites: string[] = []
    useActualNativeDelivery(ptyWrites)
    let workspaceCurrent = true
    sourceContext.assertCurrent.mockImplementation(() => {
      if (!workspaceCurrent) {
        throw new Error('workspace generation changed')
      }
    })
    mocks.statUserOpenedPath.mockResolvedValue({ isDirectory: true, escapesWorktree: false })
    mocks.resolveAgentStagingWorktreePath.mockReturnValue('\\\\wsl.localhost\\Ubuntu\\home\\target')
    mocks.isWorktreeUsingLocalWslRuntime.mockReturnValue(true)
    let finishStaging!: (result: {
      resolvedPaths: string[]
      skipped: never[]
      failed: never[]
    }) => void
    const stagedPaths = new Promise<{
      resolvedPaths: string[]
      skipped: never[]
      failed: never[]
    }>((resolve) => {
      finishStaging = resolve
    })
    const resolveDroppedPathsForAgent = vi.fn(() => stagedPaths)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { fs: { resolveDroppedPathsForAgent } }
    })

    const pending = captureNativeTerminalFileDrop(nativeDropArgs(['C:/probe/readme.md']))([
      'C:/prepared/readme.md'
    ])
    await vi.waitFor(() => expect(resolveDroppedPathsForAgent).toHaveBeenCalledTimes(1))
    workspaceCurrent = false
    finishStaging({ resolvedPaths: ['/mnt/target/readme.md'], skipped: [], failed: [] })
    await pending

    expect(resolveDroppedPathsForAgent).toHaveBeenCalledWith({
      paths: ['C:/prepared/readme.md'],
      worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\target'
    })
    expect(ptyWrites).toHaveLength(0)
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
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

  it('requires affirmative workspace proof before opening a local preview path', async () => {
    const path = 'C:/outside/readme.MD'
    const onIneligible = vi.fn()
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: false,
      escapesWorktree: false
    })

    await openEditorFileDropPaths(
      sourceContext,
      {
        worktreeId: 'workspace-a',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent: () => true
        }
      },
      { paths: [path], clientLocalPaths: true, isCurrent: () => true, onIneligible }
    )

    expect(mocks.statUserOpenedPath).toHaveBeenCalledWith(sourceContext.fileContext, path, {
      requireWorkspaceContainment: true
    })
    expect(onIneligible).toHaveBeenCalledWith({
      kind: 'source-paths',
      paths: [path],
      isCurrent: expect.any(Function)
    })
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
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
          isInsideWorkspace: true,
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

  it('keeps remote native Markdown drops on ordinary staging without preview upload', async () => {
    const paths = ['C:/source/readme.md']
    const remoteContext = remoteMarkdownContext()
    useRemoteTerminalOwner()
    mocks.importExternalPathsToRuntime.mockRejectedValue(new Error('preview upload forbidden'))
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: true,
      escapesWorktree: false
    })
    routeEditorOpenThroughPathOpener(remoteContext)

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.importExternalPathsToRuntime).not.toHaveBeenCalled()
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.stageClientFilesForAgent).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop.mock.calls[0]?.[0].dataPaths).toEqual(paths)
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('surfaces ordinary remote staging failure without preview retry', async () => {
    const paths = ['C:/source/readme.md']
    useRemoteTerminalOwner()
    mocks.deliverNativeTerminalFileDrop.mockRejectedValue(new Error('ambiguous import result'))

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.importExternalPathsToRuntime).not.toHaveBeenCalled()
    expect(mocks.deliverNativeTerminalFileDrop).toHaveBeenCalledTimes(1)
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('surfaces a preview publication failure without terminal fallback', async () => {
    const paths = ['C:/source/readme.MD']
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: true,
      escapesWorktree: false
    })
    mocks.openMarkdownPreview.mockImplementationOnce(() => {
      throw new Error('preview publication failed')
    })
    routeEditorOpenThroughPathOpener(sourceContext)

    await handleNativeTerminalFileDrop(nativeDropArgs(paths))

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('Could not open'))
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
  })

  it('does not fall back when the captured native preview target goes stale after await', async () => {
    let stale = false
    destinationOwner.assertCurrent.mockImplementation(() => {
      if (stale) {
        throw new Error('owner changed')
      }
    })
    mocks.openPreview.mockImplementation(async () => {
      stale = true
      await Promise.resolve()
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(['C:/source/readme.md']))

    expect(mocks.openPreview).toHaveBeenCalledTimes(1)
    expect(mocks.deliverNativeTerminalFileDrop).not.toHaveBeenCalled()
  })

  it('surfaces a refused preview without pasting to the terminal', async () => {
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: true,
      escapesWorktree: false
    })

    await handleNativeTerminalFileDrop(nativeDropArgs(['C:/source/readme.md']))

    expect(mocks.openPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith('Could not open Markdown preview.')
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
