// @vitest-environment happy-dom
// Perf contract for PR #52674: discard-protection transitions must not trigger
// cross-workspace prompt reconciliation or scale with workspace count.
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserLocalPagePrompt } from '../../../../../shared/browser/prompts/browser-page-prompt'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import * as workspaceResolution from '@/lib/browser/workspace/browser-workspace-source-resolution'
import {
  browserGuestActivity,
  onBrowserGuestActivity,
  registerBrowserGuestActivity,
  setBrowserGuestVisible,
  unregisterBrowserGuestActivity,
  updateBrowserGuestProtection
} from './browser-guest-activity'
import { clearHeldBrowserPagePrompts } from '../page-prompts/browser-page-prompt-held-state'
import { BrowserPagePrompts } from '../page-prompts/browser-page-prompts'

const initialStoreSnapshot = {
  browserTabsByWorktree: useAppStore.getState().browserTabsByWorktree,
  browserPagesByWorkspace: useAppStore.getState().browserPagesByWorkspace,
  unifiedTabsByWorktree: useAppStore.getState().unifiedTabsByWorktree,
  groupsByWorktree: useAppStore.getState().groupsByWorktree,
  activeGroupIdByWorktree: useAppStore.getState().activeGroupIdByWorktree
}

function seedWorkspaces(count: number): void {
  const browserTabsByWorktree: typeof initialStoreSnapshot.browserTabsByWorktree = {}
  const browserPagesByWorkspace: typeof initialStoreSnapshot.browserPagesByWorkspace = {}
  for (let i = 0; i < count; i++) {
    const worktreeId = `wt-${i}`
    const workspaceId = `ws-${i}`
    const pageId = `page-${i}`
    browserTabsByWorktree[worktreeId] = [
      {
        id: workspaceId,
        worktreeId,
        url: 'https://example.com',
        title: `Example ${i}`,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null,
        loadError: null,
        createdAt: 1,
        activePageId: pageId,
        pageIds: [pageId]
      }
    ]
    browserPagesByWorkspace[workspaceId] = [
      {
        id: pageId,
        workspaceId,
        worktreeId,
        url: 'https://example.com',
        title: `Example ${i}`,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null,
        loadError: null,
        createdAt: 1
      }
    ]
  }
  useAppStore.setState({ browserTabsByWorktree, browserPagesByWorkspace })
}

function measureProtectionTransitions(workspaceCount: number): {
  activityEvents: number
  workspaceLookups: number
  promptRespondedOnVisibility: boolean
} {
  seedWorkspaces(workspaceCount)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getWebContentsId is read by browserGuestActivity.
  registerBrowserGuestActivity('page-0', { getWebContentsId: () => 10 } as Electron.WebviewTag)
  setBrowserGuestVisible('page-0', false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getWebContentsId is read by browserGuestActivity.
  registerBrowserGuestActivity('page-1', { getWebContentsId: () => 11 } as Electron.WebviewTag)
  setBrowserGuestVisible('page-1', false)

  let sendRequest: (request: BrowserLocalPagePrompt) => void = () => {}
  const respondPagePrompt = vi.fn(async () => 'answered' as const)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browser: {
        onPagePromptRequest: (callback: typeof sendRequest) => {
          sendRequest = callback
          return () => {}
        },
        onPagePromptClosed: () => () => {},
        respondPagePrompt
      }
    }
  })

  const view = render(
    <ConfirmationDialogContext.Provider value={async () => true}>
      <BrowserPagePrompts />
    </ConfirmationDialogContext.Provider>
  )

  act(() => {
    sendRequest({
      requestId: 'prompt-0',
      browserPageId: 'page-0',
      kind: 'javascript-dialog',
      details: { type: 'confirm', message: 'Leave?', defaultPromptText: '', origin: null }
    })
  })

  let activityEvents = 0
  const stopActivity = onBrowserGuestActivity(() => {
    activityEvents += 1
  })
  const resolveSpy = vi.spyOn(workspaceResolution, 'resolveBrowserWorkspaceOwner')

  try {
    for (let i = 0; i < 10; i++) {
      updateBrowserGuestProtection({
        browserPageId: 'page-1',
        webContentsId: 11,
        protection: 'protected',
        reason: 'beforeunload'
      })
      expect(browserGuestActivity.get('page-1')?.protection).toBe('protected')
      updateBrowserGuestProtection({
        browserPageId: 'page-1',
        webContentsId: 11,
        protection: 'discardable',
        reason: 'clean'
      })
      expect(browserGuestActivity.get('page-1')?.protection).toBe('discardable')
    }

    const workspaceLookups = resolveSpy.mock.calls.length
    const measuredActivityEvents = activityEvents

    // Control: becoming visible on the prompted page still reconciles and resolves its prompt.
    act(() => {
      setBrowserGuestVisible('page-0', true)
    })

    return {
      activityEvents: measuredActivityEvents,
      workspaceLookups,
      promptRespondedOnVisibility: resolveSpy.mock.calls.length > workspaceLookups
    }
  } finally {
    stopActivity()
    resolveSpy.mockRestore()
    view.unmount()
    unregisterBrowserGuestActivity('page-0')
    unregisterBrowserGuestActivity('page-1')
    clearHeldBrowserPagePrompts()
    useAppStore.setState(initialStoreSnapshot)
  }
}

afterEach(() => {
  unregisterBrowserGuestActivity('page-0')
  unregisterBrowserGuestActivity('page-1')
  clearHeldBrowserPagePrompts()
  useAppStore.setState(initialStoreSnapshot)
})

describe('browser guest protection fanout perf contract', () => {
  it('does zero prompt reconciliation or workspace resolution on protection updates at N and 10N workspaces', async () => {
    const small = measureProtectionTransitions(20)
    const large = measureProtectionTransitions(200)

    expect(small.activityEvents).toBe(0)
    expect(large.activityEvents).toBe(0)
    expect(small.workspaceLookups).toBe(0)
    expect(large.workspaceLookups).toBe(0)
    await waitFor(() => {
      expect(small.promptRespondedOnVisibility).toBe(true)
      expect(large.promptRespondedOnVisibility).toBe(true)
    })
  })
})
