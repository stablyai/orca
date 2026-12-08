// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WORKSPACE_FILE_DRAG_SOURCE_MIME,
  WORKSPACE_FILE_PATHS_MIME
} from '@/lib/files/drop/workspace-file-drag'
import { handleInternalTerminalFileDrop } from './terminal-drop-handler'

const mocks = vi.hoisted(() => ({
  captureEditorFileDropContext: vi.fn(),
  captureEditorFileDropOpen: vi.fn(),
  captureTerminalDropTarget: vi.fn(),
  captureTerminalDropTransportOwner: vi.fn(),
  getConnectionId: vi.fn(),
  getCurrentTerminalDropTransport: vi.fn(),
  resolveAgentStagingWorktreePath: vi.fn(),
  resolveInternalTerminalDropPane: vi.fn(),
  resolveTerminalDropTargetShell: vi.fn(),
  openPreview: vi.fn(),
  statUserOpenedPath: vi.fn(),
  toastError: vi.fn(),
  writeTerminalDropPathsToCapturedTarget: vi.fn(),
  assertSourceCurrent: vi.fn(),
  assertDestinationCurrent: vi.fn(),
  focus: vi.fn(),
  sendInputAccepted: vi.fn()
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
vi.mock('@/components/editor/file-drop/editor-dropped-file-open', () => ({
  captureEditorFileDropOpen: mocks.captureEditorFileDropOpen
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
  mocks.captureEditorFileDropContext.mockReturnValue(sourceContext)
  mocks.captureEditorFileDropOpen.mockReturnValue(mocks.openPreview)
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
  mocks.openPreview.mockResolvedValue(undefined)
})

describe('handleInternalTerminalFileDrop with the workspace path decoder', () => {
  it('preserves folder descendants on Alt drop without previewing the mixed batch', async () => {
    const paths = ['C:/source/folder', 'C:/source/folder/readme.md', 'C:/source/other.md']

    const result = await drop(paths, true)

    expect(result).toEqual({ status: 'pasted', pathCount: 3 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual(paths)
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })

  it('keeps the existing descendant collapse on non-Alt drop', async () => {
    const paths = ['C:/source/folder', 'C:/source/folder/readme.md', 'C:/source/other.md']

    const result = await drop(paths, false)

    expect(result).toEqual({ status: 'pasted', pathCount: 2 })
    expect(mocks.writeTerminalDropPathsToCapturedTarget.mock.calls[0]?.[0].paths).toEqual([
      'C:/source/folder',
      'C:/source/other.md'
    ])
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })
})
