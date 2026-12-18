import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openFileInBrowserTab } from '@/lib/browser/documents/file-preview'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn()
}))
vi.mock('@/lib/browser/documents/file-preview', () => ({
  getWorkspaceFilePreviewPlan: vi.fn(() => ({ status: 'doc-preview' })),
  openFileInBrowserTab: vi.fn()
}))

const crossWorkspaceTarget = {
  filePath: '/srv/repo-b/report.html',
  worktreeId: 'wt-repo-b',
  placementWorkspaceId: 'folder:fw-chat',
  clientLocal: false,
  canOpenWithSystemDefault: false
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('openTerminalHtmlFileInBrowser cross-workspace placement', () => {
  it('reveals the clicked workspace and previews the holder file there', () => {
    expect(openTerminalHtmlFileInBrowser(crossWorkspaceTarget)).toBe(true)

    expect(activateAndRevealWorkspace).toHaveBeenCalledWith('folder:fw-chat', {
      providesInitialSurface: true
    })
    expect(openFileInBrowserTab).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/srv/repo-b/report.html',
        worktreeId: 'wt-repo-b',
        placementWorkspaceId: 'folder:fw-chat'
      })
    )
  })

  it('forwards the placement to a linked open, which reveals through its own route', () => {
    const linkContext = { linkIntent: null, isCurrentRequest: () => true }

    openTerminalHtmlFileInBrowser({
      ...crossWorkspaceTarget,
      fileExecutionHostId: 'runtime:paired-studio',
      linkContext
    })

    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(openFileInBrowserTab).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-repo-b',
        placementWorkspaceId: 'folder:fw-chat',
        fileExecutionHostId: 'runtime:paired-studio',
        linkContext
      })
    )
  })
})
