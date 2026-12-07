import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { writeTerminalDropPathsToCapturedTarget as writeTerminalDropPathsToCapturedTargetFn } from './terminal-drop-path-writer'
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
  statUserOpenedPath: vi.fn(),
  toastError: vi.fn(),
  writeTerminalDropPathsToCapturedTarget: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionId: mocks.getConnectionId
}))
vi.mock('@/lib/files/drop/workspace-file-drag', () => ({
  isResolvedWorkspaceFileDragExecutionHost: () => true,
  readWorkspaceFileDragPaths: mocks.readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource: mocks.readWorkspaceFileDragSource
}))
vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: mocks.resolveAgentStagingWorktreePath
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
  getTerminalInternalFileDropRejectionMessage: (_reason: string) => 'Rejected'
}))
vi.mock('./terminal-native-file-drop-destination', () => ({}))
vi.mock('@/components/editor/file-drop/editor-dropped-file-open', () => ({
  captureEditorFileDropOpen: mocks.captureEditorFileDropOpen
}))
vi.mock('@/components/editor/file-drop/editor-file-drop-ownership', () => ({
  captureEditorFileDropContext: mocks.captureEditorFileDropContext,
  showOwnerChangedError: vi.fn()
}))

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
  mocks.statUserOpenedPath.mockImplementation(async (_context: unknown, path: string) => {
    if (path.endsWith('/folder.md')) {
      return { isDirectory: true, escapesWorktree: false }
    }
    if (path.endsWith('/missing.md')) {
      throw new Error('ENOENT')
    }
    return { isDirectory: false, escapesWorktree: false }
  })
})

describe('captureTerminalMarkdownDrop', () => {
  it('classifies internal paths from the stamped workspace and returns failures to the terminal in order', async () => {
    const source = { workspaceId: 'workspace-a', executionHostId: 'local' as const }
    const paths = [
      'C:/source/first.md',
      'C:/source/readme.txt',
      'C:/source/folder.md',
      'C:/source/missing.md',
      'C:/source/last.md'
    ]

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-b',
      source,
      owner: destinationOwner,
      isPaneCurrent: () => true
    })(paths)

    expect(mocks.captureEditorFileDropContext).toHaveBeenCalledWith('workspace-a', true)
    expect(mocks.statUserOpenedPath.mock.calls.map(([context]) => context)).toEqual([
      sourceContext.fileContext,
      sourceContext.fileContext,
      sourceContext.fileContext,
      sourceContext.fileContext
    ])
    expect(result.terminalPaths).toEqual([
      'C:/source/readme.txt',
      'C:/source/folder.md',
      'C:/source/missing.md'
    ])

    await result.openPreview()
    expect(mocks.captureEditorFileDropOpen).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'workspace-b' }),
      source,
      sourceContext
    )
    expect(mocks.openPreview).toHaveBeenCalledWith(['C:/source/first.md', 'C:/source/last.md'], {
      preclassifiedMarkdownFiles: [
        { filePath: 'C:/source/first.md', escapesWorktree: false },
        { filePath: 'C:/source/last.md', escapesWorktree: false }
      ]
    })
  })

  it('cancels without falling back when the stamped source generation is already stale', async () => {
    sourceContext.assertCurrent.mockImplementation(() => {
      throw new Error('source host changed')
    })
    const paths = ['C:/source/a.md', 'C:/source/b.md']

    const result = await captureTerminalMarkdownDrop({
      worktreeId: 'workspace-b',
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
      worktreeId: 'workspace-b',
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

  it('cancels the whole batch when the source turns stale after an earlier successful stat', async () => {
    const paths = ['C:/source/first.md', 'C:/source/second.md', 'C:/source/remaining.txt']
    let sourceStale = false
    sourceContext.assertCurrent.mockImplementation(() => {
      if (sourceStale) {
        throw new Error('source host changed')
      }
    })
    mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths })
    mocks.statUserOpenedPath.mockImplementation(async (_context: unknown, path: string) => {
      if (path.endsWith('second.md')) {
        sourceStale = true
      }
      return { isDirectory: false, escapesWorktree: false }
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

    expect(result).toEqual({ status: 'cancelled', reason: 'target-stale', pathCount: 0 })
    expect(mocks.statUserOpenedPath.mock.calls.map(([, path]) => path)).toEqual(paths.slice(0, 2))
    expect(mocks.writeTerminalDropPathsToCapturedTarget).not.toHaveBeenCalled()
    expect(mocks.openPreview).not.toHaveBeenCalled()
  })
  it('stops remaining terminal writes when the source turns stale during an accepted path', async () => {
    let acceptFirstWrite!: (accepted: boolean) => void
    const firstWriteAccepted = new Promise<boolean>((resolve) => {
      acceptFirstWrite = resolve
    })
    const ptyWrites: string[] = []
    terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
      ptyWrites.push(data)
      return ptyWrites.length === 1 ? firstWriteAccepted : Promise.resolve(true)
    })
    let sourceStale = false
    sourceContext.assertCurrent.mockImplementation(() => {
      if (sourceStale) {
        throw new Error('source host changed')
      }
    })
    const paths = ['C:/source/a.md', 'C:/source/b.txt', 'C:/source/c.txt']
    mocks.readWorkspaceFileDragPaths.mockReturnValue({ status: 'ok', paths })
    mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
      async (args: TerminalDropPathWriterArgs) => {
        const actualWriter = await vi.importActual<TerminalDropPathWriterModule>(
          './terminal-drop-path-writer'
        )
        return actualWriter.writeTerminalDropPathsToCapturedTarget(args)
      }
    )
    mocks.captureEditorFileDropOpen.mockImplementation(
      (options: { markdownPreview?: { isCurrent?: () => boolean } }) => async () => {
        if (options.markdownPreview?.isCurrent?.()) {
          await mocks.openPreview()
        }
      }
    )

    const pendingDrop = handleInternalTerminalFileDrop({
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

    await vi.waitFor(() => expect(ptyWrites).toHaveLength(1))
    sourceStale = true
    acceptFirstWrite(true)
    const result = await pendingDrop

    expect(ptyWrites).toHaveLength(1)
    expect(ptyWrites[0]).toContain('b.txt')
    expect(ptyWrites[0]).not.toContain('c.txt')
    expect(result).toEqual({ status: 'cancelled', reason: 'target-stale', pathCount: 1 })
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
    const actualWriter = await vi.importActual<TerminalDropPathWriterModule>(
      './terminal-drop-path-writer'
    )

    const result = await actualWriter.writeTerminalDropPathsToCapturedTarget({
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
  it('keeps ordinary multi-path drops working without a Markdown freshness callback', async () => {
    const ptyWrites: string[] = []
    terminalTransport.sendInputAccepted.mockImplementation((data: string) => {
      ptyWrites.push(data)
      return Promise.resolve(true)
    })
    mocks.writeTerminalDropPathsToCapturedTarget.mockImplementation(
      async (args: TerminalDropPathWriterArgs) => {
        const actualWriter = await vi.importActual<TerminalDropPathWriterModule>(
          './terminal-drop-path-writer'
        )
        return actualWriter.writeTerminalDropPathsToCapturedTarget(args)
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
