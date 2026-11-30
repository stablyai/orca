// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useClientHostedPageAttachment } from './use-client-hosted-page-attachment'

const wakeBrowserClientPage = vi.hoisted(() =>
  vi.fn((_page: unknown, _onMounted: () => void, onUnavailable: () => void) => {
    onUnavailable()
    return () => {}
  })
)
vi.mock('../../host-guest/client-pages/browser-client-page-renderer-installation', () => ({
  wakeBrowserClientPage
}))
vi.mock('../../host-guest/client-pages/browser-client-page-paint-retention', () => ({
  whenBrowserClientPageContainerShown: (_container: HTMLElement, onShown: () => void) => {
    onShown()
    return () => {}
  }
}))

function renderAttachment() {
  const onUpdatePageState = vi.fn()
  const hook = renderHook(() => useClientHostedPageAttachment('page-a', onUpdatePageState))
  return { hook, onUpdatePageState }
}

describe('useClientHostedPageAttachment', () => {
  it('offers no reload retry while a guest is attached', () => {
    const { hook } = renderAttachment()
    expect(hook.result.current.attachmentError).toBeNull()
    expect(hook.result.current.reloadRecovery.onGuestMissing).toBeUndefined()
  })

  it('lets reload attach again after main re-parks a page whose reopen failed', () => {
    const { hook, onUpdatePageState } = renderAttachment()
    // A re-parked page was never marked freed in this window, so its loss reads as final.
    act(() => hook.result.current.recoverLostGuest(document.createElement('div'), 3))
    expect(hook.result.current.attachmentError).toBe('browser_client_page_guest_unavailable')
    expect(onUpdatePageState).toHaveBeenCalledWith('page-a', { loading: false })

    const retry = hook.result.current.reloadRecovery.onGuestMissing
    expect(retry).toBeTypeOf('function')
    act(() => retry?.())
    // The pane's attach effect re-runs on this revision, and its missing page goes to wake.
    expect(hook.result.current.remountRevision).toBe(1)
  })

  it('lets reload attach again after a wake found no page to remount', () => {
    const { hook } = renderAttachment()
    act(() => {
      hook.result.current.wakeWhenShown(
        document.createElement('div'),
        3,
        'browser_client_page_renderer_visible_page_unavailable'
      )
    })
    expect(wakeBrowserClientPage).toHaveBeenCalledWith(
      { browserPageId: 'page-a', pageHostGeneration: 3 },
      expect.any(Function),
      expect.any(Function)
    )
    expect(hook.result.current.attachmentError).toBe(
      'browser_client_page_renderer_visible_page_unavailable'
    )
    act(() => hook.result.current.reloadRecovery.onGuestMissing?.())
    expect(hook.result.current.remountRevision).toBe(1)

    act(() => hook.result.current.setAttachmentError(null))
    expect(hook.result.current.reloadRecovery.onGuestMissing).toBeUndefined()
  })
})
