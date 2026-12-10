import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  statUserOpenedPathMock,
  activateAndRevealWorkspaceMock,
  openFileInBrowserTabMock,
  openLinkedFileInEditorMock,
  sharedBotHostForMock,
  runtimeEnvironmentSupportsCapabilitiesMock
} = vi.hoisted(() => ({
  statUserOpenedPathMock: vi.fn(),
  activateAndRevealWorkspaceMock: vi.fn(),
  openFileInBrowserTabMock: vi.fn(),
  openLinkedFileInEditorMock: vi.fn(),
  sharedBotHostForMock: vi.fn(),
  runtimeEnvironmentSupportsCapabilitiesMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn() }
}))

vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: statUserOpenedPathMock
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: activateAndRevealWorkspaceMock
}))

vi.mock('@/lib/browser/documents/file-preview', () => ({
  openFileInBrowserTab: openFileInBrowserTabMock
}))

vi.mock('@/components/terminal-pane/links/files/terminal-file-link-editor-open', () => ({
  openLinkedFileInEditor: openLinkedFileInEditorMock
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  sharedBotHostFor: sharedBotHostForMock
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapabilities: runtimeEnvironmentSupportsCapabilitiesMock
}))

import { openBotItemFile, type BotItemFileContext } from './bot-item-file-open'

const context: BotItemFileContext = {
  fileLinkContext: {
    worktreeId: 'folder:bot-1',
    worktreePath: '/tmp/bot-folder',
    runtimeEnvironmentId: null
  },
  runtimeContext: {
    target: { kind: 'local' },
    worktreeId: 'folder:bot-1',
    worktreePath: '/tmp/bot-folder'
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  statUserOpenedPathMock.mockResolvedValue({ escapesWorktree: false, isDirectory: false })
  sharedBotHostForMock.mockReturnValue(null)
  runtimeEnvironmentSupportsCapabilitiesMock.mockResolvedValue([true])
})

describe('openBotItemFile', () => {
  it('routes linked .html files to sandboxed document preview', async () => {
    openFileInBrowserTabMock.mockReturnValue({ status: 'doc-preview' })

    await openBotItemFile('report/index.html', context)

    expect(activateAndRevealWorkspaceMock).toHaveBeenCalledWith('folder:bot-1', {
      providesInitialSurface: true
    })
    expect(openFileInBrowserTabMock).toHaveBeenCalledWith({
      filePath: '/tmp/bot-folder/report/index.html',
      worktreeId: 'folder:bot-1',
      sandboxed: true
    })
    expect(openLinkedFileInEditorMock).not.toHaveBeenCalled()
  })

  it('falls back to the editor when sandboxed preview is unsupported', async () => {
    openFileInBrowserTabMock.mockReturnValue({
      status: 'unsupported',
      message: 'Preview unavailable',
      reason: 'no-channel'
    })

    await openBotItemFile('report/index.htm', context)

    expect(openFileInBrowserTabMock).toHaveBeenCalledWith({
      filePath: '/tmp/bot-folder/report/index.htm',
      worktreeId: 'folder:bot-1',
      sandboxed: true
    })
    expect(openLinkedFileInEditorMock).toHaveBeenCalledWith(
      {
        filePath: '/tmp/bot-folder/report/index.htm',
        relativePath: 'report/index.htm',
        worktreeId: 'folder:bot-1',
        runtimeEnvironmentId: null
      },
      null,
      { line: null, column: null },
      expect.any(Function)
    )
  })

  it('keeps non-HTML linked files in the editor', async () => {
    await openBotItemFile('notes.md', context)

    expect(openFileInBrowserTabMock).not.toHaveBeenCalled()
    expect(openLinkedFileInEditorMock).toHaveBeenCalledWith(
      {
        filePath: '/tmp/bot-folder/notes.md',
        relativePath: 'notes.md',
        worktreeId: 'folder:bot-1',
        runtimeEnvironmentId: null
      },
      null,
      { line: null, column: null },
      expect.any(Function)
    )
  })

  it('falls back to the editor on an older paired host lacking files.readDocPreview', async () => {
    runtimeEnvironmentSupportsCapabilitiesMock.mockResolvedValue([false])
    const remoteContext: BotItemFileContext = {
      fileLinkContext: {
        worktreeId: 'folder:bot-remote',
        worktreePath: '/remote/bot-folder',
        runtimeEnvironmentId: 'env-old'
      },
      runtimeContext: {
        target: { kind: 'environment', environmentId: 'env-old' },
        worktreeId: 'folder:bot-remote',
        worktreePath: '/remote/bot-folder'
      }
    }

    await openBotItemFile('report/index.html', remoteContext)

    expect(runtimeEnvironmentSupportsCapabilitiesMock).toHaveBeenCalledWith('env-old', [
      'files.readDocPreview'
    ])
    expect(openFileInBrowserTabMock).not.toHaveBeenCalled()
    expect(openLinkedFileInEditorMock).toHaveBeenCalledWith(
      {
        filePath: '/remote/bot-folder/report/index.html',
        relativePath: 'report/index.html',
        worktreeId: 'folder:bot-remote',
        runtimeEnvironmentId: 'env-old'
      },
      null,
      { line: null, column: null },
      expect.any(Function)
    )
  })

  it('falls back to the editor on a chats-only shared bot host lacking workspace-tier capability', async () => {
    sharedBotHostForMock.mockReturnValue({ environmentId: 'env-shared', botId: 'bot-1' })
    runtimeEnvironmentSupportsCapabilitiesMock.mockResolvedValue([true, false])
    const sharedContext: BotItemFileContext = {
      fileLinkContext: {
        worktreeId: 'folder:bot-shared',
        worktreePath: '/shared/bot-folder',
        runtimeEnvironmentId: 'env-shared'
      },
      runtimeContext: {
        target: { kind: 'environment', environmentId: 'env-shared' },
        worktreeId: 'folder:bot-shared',
        worktreePath: '/shared/bot-folder'
      }
    }

    await openBotItemFile('report/index.html', sharedContext)

    expect(runtimeEnvironmentSupportsCapabilitiesMock).toHaveBeenCalledWith('env-shared', [
      'files.readDocPreview',
      'bots.share-workspaces.v1'
    ])
    expect(openFileInBrowserTabMock).not.toHaveBeenCalled()
    expect(openLinkedFileInEditorMock).toHaveBeenCalledWith(
      {
        filePath: '/shared/bot-folder/report/index.html',
        relativePath: 'report/index.html',
        worktreeId: 'folder:bot-shared',
        runtimeEnvironmentId: 'env-shared'
      },
      null,
      { line: null, column: null },
      expect.any(Function)
    )
  })
})
