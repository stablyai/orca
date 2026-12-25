// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { releaseDocPreviewGrant } from '@/lib/browser/documents/doc-preview-grants'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { HtmlDocPreview } from './HtmlDocPreview'

vi.mock('@/components/browser-pane/annotate/browser-guest-annotate-overlays', () => ({
  BrowserGuestAnnotateOverlays: () => null
}))
vi.mock('./doc-preview-toolbar', () => ({
  DocPreviewToolbar: () => null
}))
const mockGuestTools = {
  elementTools: {},
  markup: { isActive: false },
  grab: { state: 'idle' },
  toolSwitch: { toggleTool: vi.fn() },
  annotationSend: {},
  grabAnnotations: {},
  browserOverlayViewport: null,
  handleAnnotationViewportMessage: vi.fn(),
  resetBrowserOverlayViewport: vi.fn()
}
const mockZoomRef = { current: null }

vi.mock('./use-doc-preview-guest-tools', () => ({
  useDocPreviewGuestTools: () => mockGuestTools
}))
vi.mock('./use-doc-preview-zoom', () => ({
  useDocPreviewZoom: () => mockZoomRef
}))
vi.mock('../host-guest/browser-guest-activity', () => ({
  setBrowserGuestVisible: vi.fn(),
  registerBrowserGuestActivity: vi.fn(),
  unregisterBrowserGuestActivity: vi.fn(),
  invalidateBrowserGuestActivity: vi.fn()
}))

const initialState = useAppStore.getState()

const confirmNever = async (): Promise<boolean> => false

describe('HtmlDocPreview guest crash recovery', () => {
  const mintGrant = vi.fn(async () => ({
    grantId: 'grant-crash-1',
    url: 'orca-preview://grant-crash-1/index.html'
  }))
  const revokeGrant = vi.fn(async () => true)
  const onLoadFailure = vi.fn(() => () => {})

  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({
      ...initialState,
      projectGroups: [
        {
          id: 'group-1',
          name: 'Remote Bots',
          parentPath: '/srv/bots',
          executionHostId: 'runtime:paired-linux',
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          projectGroupId: 'group-1',
          name: 'Remote Bot',
          folderPath: '/srv/bots/group',
          executionHostId: 'runtime:paired-linux'
        })
      ]
    })
    vi.stubGlobal(
      'window',
      Object.assign(window, {
        api: {
          docPreview: {
            mintGrant,
            revokeGrant,
            onLoadFailure,
            onExternalLink: vi.fn(() => () => {})
          },
          ui: {
            writeClipboardText: vi.fn(async () => {})
          }
        }
      })
    )
  })

  afterEach(() => {
    cleanup()
    releaseDocPreviewGrant('preview-crash-1')
    useAppStore.setState(initialState)
  })

  it('transitions to the unavailable fallback when the preview webview process crashes', async () => {
    const { container, unmount } = render(
      <ConfirmationDialogContext.Provider value={confirmNever}>
        <HtmlDocPreview
          previewId="preview-crash-1"
          browserWorkspaceId="ws-1"
          filePath="/srv/home/.config/orca/agent-session-attachments/example/index.html"
          relativePath="/srv/home/.config/orca/agent-session-attachments/example/index.html"
          worktreeId="folder:fw-remote"
          worktreeRoot="/srv/bots/group"
          hostLabel={null}
          chromeShortcutScope="focused"
          runtimeEnvironmentId="paired-linux"
        />
      </ConfirmationDialogContext.Provider>
    )

    const webview = await waitFor(() => {
      const el = container.querySelector('webview')
      expect(el).not.toBeNull()
      return el
    })

    await act(async () => {
      webview?.dispatchEvent(new Event('did-stop-loading'))
    })
    expect(screen.queryByText('Preview unavailable')).toBeNull()

    await act(async () => {
      webview?.dispatchEvent(new Event('render-process-gone'))
    })
    expect(screen.getByText('Preview unavailable')).not.toBeNull()

    unmount()
  })
})
