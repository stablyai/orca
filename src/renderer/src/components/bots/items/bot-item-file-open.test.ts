import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  statUserOpenedPathMock,
  activateAndRevealWorkspaceMock,
  openFileInBrowserTabMock,
  openLinkedFileInEditorMock
} = vi.hoisted(() => ({
  statUserOpenedPathMock: vi.fn(),
  activateAndRevealWorkspaceMock: vi.fn(),
  openFileInBrowserTabMock: vi.fn(),
  openLinkedFileInEditorMock: vi.fn()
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
})
