// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WindowsPathAccessModule from '@/lib/files/os-open/windows-path-access'
import {
  readWorkspaceFileDragPaths,
  WORKSPACE_FILE_DRAG_SOURCE_MIME,
  WORKSPACE_FILE_PATHS_MIME
} from '@/lib/files/drop/workspace-file-drag'
import { handleInternalTerminalFileDrop } from './terminal-drop-handler'

const mocks = vi.hoisted(() => ({
  captureEditorFileDropContext: vi.fn(),
  captureTerminalDropTarget: vi.fn(),
  captureTerminalDropTransportOwner: vi.fn(),
  isWindowsDesktopClient: vi.fn(),
  getConnectionId: vi.fn(),
  getCurrentTerminalDropTransport: vi.fn(),
  resolveAgentStagingWorktreePath: vi.fn(),
  resolveInternalTerminalDropPane: vi.fn(),
  resolveTerminalDropTargetShell: vi.fn(),
  openMarkdownPreview: vi.fn(),
  statUserOpenedPath: vi.fn(),
  toastError: vi.fn(),
  writeTerminalDropPathsToCapturedTarget: vi.fn(),
  assertSourceCurrent: vi.fn(),
  assertDestinationCurrent: vi.fn(),
  focus: vi.fn(),
  sendInputAccepted: vi.fn()
}))

vi.mock('@/lib/files/os-open/windows-path-access', async (importOriginal) => ({
  ...(await importOriginal<typeof WindowsPathAccessModule>()),
  isWindowsDesktopClient: mocks.isWindowsDesktopClient
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionId: mocks.getConnectionId
}))
vi.mock('../terminal-input-activity', () => ({ recordTerminalUserInputForLeaf: vi.fn() }))
vi.mock('../recent-terminal-images', () => ({ recordRecentTerminalImage: vi.fn() }))
vi.mock('@/components/editor/file-drop/editor-file-drop-ownership', () => ({
  captureEditorFileDropContext: mocks.captureEditorFileDropContext,
  canOpenEditorFileDrop: vi.fn(() => true),
  showOwnerChangedError: vi.fn()
}))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      openFile: vi.fn(),
      openMarkdownPreview: mocks.openMarkdownPreview,
      setActiveTabType: vi.fn()
    })
  }
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: mocks.statUserOpenedPath
}))
vi.mock('@/lib/path', () => ({
  basename: (path: string) =>
    path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\\\')) + 1)
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => null
}))
vi.mock('./terminal-drop-target', () => ({
  captureTerminalDropTarget: mocks.captureTerminalDropTarget,
  getCurrentTerminalDropTransport: mocks.getCurrentTerminalDropTransport
}))
vi.mock('./terminal-drop-transport-owner', () => ({
  captureTerminalDropTransportOwner: mocks.captureTerminalDropTransportOwner
}))
vi.mock('./terminal-drop-shell', () => ({
  resolveTerminalDropTargetShell: mocks.resolveTerminalDropTargetShell
}))
vi.mock('./terminal-drop-path-writer', () => ({
  writeTerminalDropPathsToCapturedTarget: mocks.writeTerminalDropPathsToCapturedTarget
}))
vi.mock('./terminal-drop-pane-resolution', () => ({
  resolveInternalTerminalDropPane: mocks.resolveInternalTerminalDropPane
}))
vi.mock('./terminal-drop-write-failure', () => ({ showTerminalDropWriteFailure: vi.fn() }))
vi.mock('./terminal-drop-internal-rejection-message', () => ({
  getTerminalInternalFileDropRejectionMessage: () => 'Rejected'
}))
vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: mocks.resolveAgentStagingWorktreePath
}))
vi.mock('./terminal-native-file-drop-destination', () => ({}))

const sourceContext = {
  fileContext: {
    target: { kind: 'local' as const },
    worktreeId: 'workspace-a',
    worktreePath: 'C:/source',
    expectedExecutionHostId: 'local' as const,
    expectedSshTargetId: undefined,
    expectedSshConnectionGeneration: undefined
  },
  worktreePath: 'C:/source',
  assertCurrent: mocks.assertSourceCurrent
}
const destinationOwner = {
  runtimeEnvironmentId: null,
  expectedExecutionHostId: 'local' as const,
  expectedSshTargetId: undefined,
  expectedSshConnectionGeneration: undefined,
  assertCurrent: mocks.assertDestinationCurrent
}
const pane = { id: 1, leafId: 'leaf-a', terminal: { focus: mocks.focus } }
const transport = {
  getExecutionHostId: () => 'local',
  getRuntimeEnvironmentId: () => null,
  sendInputAccepted: mocks.sendInputAccepted
}
const dropTargetSnapshot = { paneId: 1, leafId: 'leaf-a', ptyId: 'pty-a', transport }

function dataTransfer(paths: readonly string[]): Pick<DataTransfer, 'getData'> {
  const payloads = new Map([
    [WORKSPACE_FILE_PATHS_MIME, JSON.stringify(paths)],
    [
      WORKSPACE_FILE_DRAG_SOURCE_MIME,
      JSON.stringify({ version: 1, executionHostId: 'local', workspaceId: 'workspace-a' })
    ]
  ])
  return { getData: (type) => payloads.get(type) ?? '' }
}

async function drop(paths: readonly string[], altKey: boolean) {
  return handleInternalTerminalFileDrop({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane lookup is mocked and does not inspect the manager.
    manager: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane lookup is mocked and only reads pane 1.
    paneTransports: new Map([[1, transport as never]]),
    worktreeId: 'workspace-a',
    tabId: 'tab-a',
    cwd: 'C:/target',
    dataTransfer: dataTransfer(paths),
    altKey
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWindowsDesktopClient.mockReturnValue(true)
  mocks.captureEditorFileDropContext.mockReturnValue(sourceContext)
  mocks.openMarkdownPreview.mockReturnValue(true)
  mocks.statUserOpenedPath.mockResolvedValue({
    isDirectory: false,
    isFile: true,
    isInsideWorkspace: true,
    escapesWorktree: false
  })
  mocks.captureTerminalDropTarget.mockReturnValue(dropTargetSnapshot)
  mocks.captureTerminalDropTransportOwner.mockReturnValue(destinationOwner)
  mocks.getConnectionId.mockReturnValue(null)
  mocks.getCurrentTerminalDropTransport.mockReturnValue(transport)
  mocks.resolveAgentStagingWorktreePath.mockReturnValue('C:/target')
  mocks.resolveInternalTerminalDropPane.mockReturnValue(pane)
  mocks.resolveTerminalDropTargetShell.mockReturnValue('powershell')
  mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
    async (args: { paths: string[] }) => ({
      sentAnyPath: true,
      targetCurrent: true,
      pathsWritten: args.paths.length
    })
  )
})

describe('handleInternalTerminalFileDrop with the workspace path decoder', () => {
  it('records zero original paths for an empty payload', () => {
    expect(readWorkspaceFileDragPaths({ getData: () => '' })).toMatchObject({
      status: 'accepted',
      pathCount: 0,
      originalPathCount: 0,
      paths: []
    })
  })

  it('previews one positively proven workspace Markdown file through the editor boundary', async () => {
    const path = 'C:/source/readme.md'

    const result = await drop([path], true)

    expect(result).toEqual({ status: 'preview-handled' })
    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.openMarkdownPreview.mock.calls[0]?.[0]).toMatchObject({
      filePath: path,
      relativePath: 'readme.md',
      worktreeId: 'workspace-a',
      language: 'markdown'
    })
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('does not preview when duplicate paths hide a multi-file original selection', async () => {
    const path = 'C:/source/readme.md'
    const result = await drop([path, path], true)

    expect(result).toEqual({ status: 'pasted', pathCount: 1 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([path])
    expect(mocks.statUserOpenedPath).not.toHaveBeenCalled()
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('reports a refused editor preview and does not write its path to the terminal', async () => {
    const path = 'C:/source/readme.md'
    mocks.openMarkdownPreview.mockReturnValue(false)

    const result = await drop([path], true)

    expect(result).toEqual({ status: 'preview-handled' })
    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith('Could not open Markdown preview.')
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
  })

  it('preserves every path in an Alt selection that contains a Markdown candidate', async () => {
    const paths = ['C:/source/folder', 'C:/source/folder/readme.md', 'C:/source/other.md']

    const result = await drop(paths, true)

    expect(result).toEqual({ status: 'pasted', pathCount: 3 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual(paths)
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('keeps descendant collapsing on Alt drops with no Markdown candidate', async () => {
    const paths = ['C:/source/folder', 'C:/source/folder/readme.txt', 'C:/source/other.txt']

    const result = await drop(paths, true)

    expect(result).toEqual({ status: 'pasted', pathCount: 2 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([
      'C:/source/folder',
      'C:/source/other.txt'
    ])
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('cancels an Alt drop when workspace proof reports a stale destination', async () => {
    const path = 'C:/source/readme.md'
    mocks.statUserOpenedPath.mockResolvedValue({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })

    const result = await drop([path], true)

    expect(result).toEqual({ status: 'cancelled', reason: 'target-stale', pathCount: 0 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })

  it('keeps the existing descendant collapse on non-Alt drop', async () => {
    const paths = ['C:/source/folder', 'C:/source/folder/readme.md', 'C:/source/other.md']

    const result = await drop(paths, false)

    expect(result).toEqual({ status: 'pasted', pathCount: 2 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([
      'C:/source/folder',
      'C:/source/other.md'
    ])
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
  })
})
