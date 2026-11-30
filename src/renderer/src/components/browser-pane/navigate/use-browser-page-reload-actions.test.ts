// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useBrowserPageReloadActions } from './use-browser-page-reload-actions'

const browserTab: BrowserPage = {
  id: 'page-a',
  workspaceId: 'workspace-1',
  worktreeId: 'worktree-1',
  url: 'https://example.com/',
  title: 'Example',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1
}

function renderReload(options: {
  onGuestMissing?: () => void
  onInitializationAction?: () => void
}) {
  const retryGuestRecovery = vi.fn()
  const hook = renderHook(() =>
    useBrowserPageReloadActions({
      browserTab,
      webviewRef: { current: null },
      retryGuestRecoveryRef: { current: retryGuestRecovery },
      onUpdatePageStateRef: { current: vi.fn() },
      ...options
    })
  )
  return { reload: hook.result.current, retryGuestRecovery }
}

describe('useBrowserPageReloadActions without a guest', () => {
  it('hands every reload entry point to the missing-guest action', () => {
    const onGuestMissing = vi.fn()
    const { reload, retryGuestRecovery } = renderReload({ onGuestMissing })

    reload.runReloadTrigger('button')
    reload.runReloadTrigger('reload')
    reload.runReloadTrigger('hard-reload')
    reload.reloadWebviewOrRecoverGuest(false)

    expect(onGuestMissing).toHaveBeenCalledTimes(4)
    expect(retryGuestRecovery).not.toHaveBeenCalled()
  })

  it('leaves a page still being initialized to its initialization action', () => {
    const onGuestMissing = vi.fn()
    const onInitializationAction = vi.fn()
    const { reload } = renderReload({ onGuestMissing, onInitializationAction })

    reload.runReloadTrigger('reload')
    reload.reloadWebviewOrRecoverGuest(false)

    expect(onInitializationAction).toHaveBeenCalledTimes(2)
    expect(onGuestMissing).not.toHaveBeenCalled()
  })
})
