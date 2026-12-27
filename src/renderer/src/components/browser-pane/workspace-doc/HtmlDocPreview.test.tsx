// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DocPreviewFailure } from '../../../../../shared/document-preview/doc-preview-scheme'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { HtmlDocPreview } from './HtmlDocPreview'

const openExternally = vi.hoisted(() => vi.fn())
vi.mock('./doc-preview-document-actions', () => ({
  openDocPreviewExternally: openExternally,
  openDocPreviewSource: vi.fn()
}))

const GRANT_ID = 'a'.repeat(32)
const initialStore = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialStore, true)
  vi.unstubAllGlobals()
})

it('opens the document that loaded after the page rewrites its own address', async () => {
  let reportFailure = (_failure: DocPreviewFailure): void => {}
  vi.stubGlobal('api', {
    browser: { setAnnotationViewportBridge: async () => true },
    ui: { onZoomBrowserPage: () => () => {} },
    docPreview: {
      mintGrant: async () => ({
        grantId: GRANT_ID,
        url: `orca-preview://${GRANT_ID}/docs/index.html`
      }),
      revokeGrant: async () => true,
      onExternalLink: () => () => {},
      onLoadFailure: (callback: typeof reportFailure) => {
        reportFailure = callback
        return () => {}
      }
    }
  })
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env',
          runtimeOwnerEnvironmentId: 'env'
        })
      ]
    }
  })
  const { container } = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <HtmlDocPreview
          previewId="page"
          browserWorkspaceId="browser"
          filePath="/repo/docs/index.html"
          relativePath="docs/index.html"
          worktreeId="wt"
          worktreeRoot="/repo"
          hostLabel={null}
          chromeShortcutScope="focused"
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  const guest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Preview guest not attached')
    }
    return webview
  })
  let guestUrl = `orca-preview://${GRANT_ID}/docs/report.html`
  Object.assign(guest, {
    canGoBack: () => true,
    canGoForward: () => false,
    getURL: () => guestUrl
  })

  act(() => {
    guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: guestUrl }))
    reportFailure({
      grantId: GRANT_ID,
      reason: 'network-blocked',
      count: 1,
      hosts: ['cdn.example.com'],
      hostCount: 1
    })
    // history.replaceState() commits no document.
    guestUrl = `orca-preview://${GRANT_ID}/private.html`
    guest.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: guestUrl }))
  })
  fireEvent.click(screen.getByRole('button', { name: 'Open in system browser' }))

  expect(openExternally).toHaveBeenCalledWith(
    expect.objectContaining({ filePath: '/repo/docs/report.html' })
  )
})
