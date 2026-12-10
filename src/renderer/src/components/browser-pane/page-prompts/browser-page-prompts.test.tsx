// @vitest-environment happy-dom
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserLocalPagePrompt } from '../../../../../shared/browser/prompts/browser-page-prompt'
import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import {
  registerBrowserGuestActivity,
  setBrowserGuestVisible,
  unregisterBrowserGuestActivity
} from '../host-guest/browser-guest-activity'
import {
  clearHeldBrowserPagePrompts,
  hasHeldBrowserPagePrompt,
  hasHeldWorktreeBrowserPrompt
} from './browser-page-prompt-held-state'
import { BrowserPagePrompts } from './browser-page-prompts'

function confirmFrom(
  browserPageId: string,
  requestId = `request-${browserPageId}`
): BrowserLocalPagePrompt<'javascript-dialog'> {
  return {
    requestId,
    browserPageId,
    kind: 'javascript-dialog',
    details: { type: 'confirm', message: browserPageId, defaultPromptText: '', origin: null }
  }
}

function showPage(browserPageId: string, visible: boolean): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the webContents id is read.
  registerBrowserGuestActivity(browserPageId, { getWebContentsId: () => 1 } as Electron.WebviewTag)
  setBrowserGuestVisible(browserPageId, visible)
}

function mountPromptHarness(
  confirmImpl: (options: ConfirmationDialogOptions) => Promise<boolean> = async () => true
) {
  let sendRequest: (request: BrowserLocalPagePrompt) => void = () => {}
  let sendClosed: (event: { requestId: string }) => void = () => {}
  const respondPagePrompt = vi.fn(async () => 'answered' as const)
  const confirm = vi.fn(confirmImpl)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browser: {
        onPagePromptRequest: (callback: typeof sendRequest) => {
          sendRequest = callback
          return () => {}
        },
        onPagePromptClosed: (callback: typeof sendClosed) => {
          sendClosed = callback
          return () => {}
        },
        respondPagePrompt
      }
    }
  })
  const view = render(
    <ConfirmationDialogContext.Provider value={confirm}>
      <BrowserPagePrompts />
    </ConfirmationDialogContext.Provider>
  )
  return {
    view,
    confirm,
    respondPagePrompt,
    sendRequest: (request: BrowserLocalPagePrompt) => act(() => sendRequest(request)),
    sendClosed: (requestId: string) => act(() => sendClosed({ requestId }))
  }
}

const initialStoreSnapshot = {
  browserTabsByWorktree: useAppStore.getState().browserTabsByWorktree,
  browserPagesByWorkspace: useAppStore.getState().browserPagesByWorkspace,
  unifiedTabsByWorktree: useAppStore.getState().unifiedTabsByWorktree,
  groupsByWorktree: useAppStore.getState().groupsByWorktree,
  activeGroupIdByWorktree: useAppStore.getState().activeGroupIdByWorktree
}

function seedBrowserWorktree(args: {
  worktreeId: string
  workspaceId: string
  pageId: string
  groupId: string
  focusedGroupId: string
  extraGroupId?: string
}): void {
  const { worktreeId, workspaceId, pageId, groupId, focusedGroupId, extraGroupId } = args
  const groups = extraGroupId
    ? [
        { id: extraGroupId, worktreeId, tabOrder: ['tab-term'], activeTabId: 'tab-term' },
        { id: groupId, worktreeId, tabOrder: ['tab-browser'], activeTabId: 'tab-browser' }
      ]
    : [{ id: groupId, worktreeId, tabOrder: ['tab-browser'], activeTabId: 'tab-browser' }]
  useAppStore.setState({
    browserTabsByWorktree: {
      ...useAppStore.getState().browserTabsByWorktree,
      [worktreeId]: [
        {
          id: workspaceId,
          worktreeId,
          url: 'https://example.com',
          title: 'Example',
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
    },
    browserPagesByWorkspace: {
      ...useAppStore.getState().browserPagesByWorkspace,
      [workspaceId]: [
        {
          id: pageId,
          workspaceId,
          worktreeId,
          url: 'https://example.com',
          title: 'Example',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          faviconUrl: null,
          loadError: null,
          createdAt: 1
        }
      ]
    },
    unifiedTabsByWorktree: {
      ...useAppStore.getState().unifiedTabsByWorktree,
      [worktreeId]: [
        {
          id: 'tab-browser',
          entityId: workspaceId,
          groupId,
          worktreeId,
          contentType: 'browser',
          label: 'Example',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    groupsByWorktree: {
      ...useAppStore.getState().groupsByWorktree,
      [worktreeId]: groups
    },
    activeGroupIdByWorktree: {
      ...useAppStore.getState().activeGroupIdByWorktree,
      [worktreeId]: focusedGroupId
    }
  })
}

afterEach(() => {
  unregisterBrowserGuestActivity('hidden')
  unregisterBrowserGuestActivity('shown')
  unregisterBrowserGuestActivity('split-browser')
  clearHeldBrowserPagePrompts()
  useAppStore.setState(initialStoreSnapshot)
})

describe('BrowserPagePrompts', () => {
  it('holds a hidden page dialog with tab/worktree badges without blocking a visible page', async () => {
    seedBrowserWorktree({
      worktreeId: 'wt-hidden',
      workspaceId: 'ws-hidden',
      pageId: 'hidden',
      groupId: 'g-hidden',
      focusedGroupId: 'g-hidden'
    })
    showPage('hidden', false)
    showPage('shown', true)
    const { confirm, respondPagePrompt, sendRequest } = mountPromptHarness()

    // Hidden asks first; it must stay held and not head-of-line block the visible page.
    sendRequest(confirmFrom('hidden'))
    sendRequest(confirmFrom('shown'))

    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(confirm.mock.calls.map(([options]) => options.description)).toEqual(['shown'])
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-hidden')).toBe(true)

    act(() => setBrowserGuestVisible('hidden', true))
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(2))
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-hidden')).toBe(false)
    expect(respondPagePrompt).toHaveBeenLastCalledWith({
      requestId: 'request-hidden',
      answer: { accept: true, promptText: '' }
    })
  })

  it('clears a held prompt and badges when closed externally before the page is shown', async () => {
    seedBrowserWorktree({
      worktreeId: 'wt-hidden',
      workspaceId: 'ws-hidden',
      pageId: 'hidden',
      groupId: 'g-hidden',
      focusedGroupId: 'g-hidden'
    })
    showPage('hidden', false)
    const { confirm, respondPagePrompt, sendRequest, sendClosed } = mountPromptHarness()

    sendRequest(confirmFrom('hidden'))
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-hidden')).toBe(true)

    // e.g. `orca dialog accept`, page navigation, or tab close while hidden.
    sendClosed('request-hidden')
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-hidden')).toBe(false)

    act(() => setBrowserGuestVisible('hidden', true))
    await Promise.resolve()
    expect(confirm).not.toHaveBeenCalled()
    expect(respondPagePrompt).not.toHaveBeenCalled()
  })

  it('holds a visible browser split prompt while another split group owns focus', async () => {
    seedBrowserWorktree({
      worktreeId: 'wt-split',
      workspaceId: 'ws-split',
      pageId: 'split-browser',
      groupId: 'g-browser',
      focusedGroupId: 'g-terminal',
      extraGroupId: 'g-terminal'
    })
    showPage('split-browser', true)
    const { confirm, respondPagePrompt, sendRequest } = mountPromptHarness()

    sendRequest(confirmFrom('split-browser'))
    await Promise.resolve()
    expect(confirm).not.toHaveBeenCalled()
    expect(hasHeldBrowserPagePrompt('split-browser')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-split')).toBe(true)

    act(() => {
      useAppStore.setState({
        activeGroupIdByWorktree: {
          ...useAppStore.getState().activeGroupIdByWorktree,
          'wt-split': 'g-browser'
        }
      })
    })
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1))
    expect(hasHeldBrowserPagePrompt('split-browser')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-split')).toBe(false)
  })

  it('re-holds an open dialog without answering main if the page hides before the user responds', async () => {
    seedBrowserWorktree({
      worktreeId: 'wt-shown',
      workspaceId: 'ws-shown',
      pageId: 'shown',
      groupId: 'g-shown',
      focusedGroupId: 'g-shown'
    })
    showPage('shown', true)
    const resolvers: ((confirmed: boolean) => void)[] = []
    const { confirm, respondPagePrompt, sendRequest } = mountPromptHarness(
      (options) =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
          options.signal?.addEventListener('abort', () => resolve(false), { once: true })
        })
    )

    sendRequest(confirmFrom('shown'))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(hasHeldBrowserPagePrompt('shown')).toBe(false)

    // Hide the page before the user answers: modal aborts, main receives no false cancel.
    act(() => setBrowserGuestVisible('shown', false))
    await Promise.resolve()
    expect(respondPagePrompt).not.toHaveBeenCalled()
    expect(hasHeldBrowserPagePrompt('shown')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-shown')).toBe(true)

    // Returning to the page re-opens the dialog and answering delivers the response.
    act(() => setBrowserGuestVisible('shown', true))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2))
    expect(hasHeldBrowserPagePrompt('shown')).toBe(false)
    act(() => resolvers[1](true))
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1))
    expect(respondPagePrompt).toHaveBeenCalledWith({
      requestId: 'request-shown',
      answer: { accept: true, promptText: '' }
    })
  })

  it('holds non-JS local prompts while their page is hidden', async () => {
    showPage('hidden', false)
    const { confirm, respondPagePrompt, sendRequest } = mountPromptHarness()

    sendRequest({
      requestId: 'request-perm',
      browserPageId: 'hidden',
      kind: 'site-permission',
      details: { origin: 'https://example.com', permissions: ['notifications'] }
    })
    await Promise.resolve()
    expect(confirm).not.toHaveBeenCalled()
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)

    act(() => setBrowserGuestVisible('hidden', true))
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1))
    expect(respondPagePrompt).toHaveBeenCalledWith({
      requestId: 'request-perm',
      answer: 'allow'
    })
  })

  it('moves the held worktree badge when a worktree is renamed while a prompt is held', () => {
    seedBrowserWorktree({
      worktreeId: 'wt-old',
      workspaceId: 'ws-rename',
      pageId: 'hidden',
      groupId: 'g-rename',
      focusedGroupId: 'g-rename'
    })
    showPage('hidden', false)
    const { sendRequest, sendClosed } = mountPromptHarness()

    sendRequest(confirmFrom('hidden'))
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-old')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-new')).toBe(false)

    act(() => {
      const current = useAppStore.getState()
      const tabs = current.browserTabsByWorktree['wt-old'] ?? []
      const nextTabsByWorktree = { ...current.browserTabsByWorktree }
      delete nextTabsByWorktree['wt-old']
      nextTabsByWorktree['wt-new'] = tabs.map((tab) => ({ ...tab, worktreeId: 'wt-new' }))
      useAppStore.setState({ browserTabsByWorktree: nextTabsByWorktree })
    })

    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-old')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-new')).toBe(true)

    sendClosed('request-hidden')
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-new')).toBe(false)
  })

  it('badges the worktree of a held prompt whose tab registers after the prompt arrived', async () => {
    showPage('hidden', false)
    const { respondPagePrompt, sendRequest } = mountPromptHarness()

    sendRequest(confirmFrom('hidden'))
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)
    expect(hasHeldWorktreeBrowserPrompt('wt-late')).toBe(false)

    act(() => {
      seedBrowserWorktree({
        worktreeId: 'wt-late',
        workspaceId: 'ws-late',
        pageId: 'hidden',
        groupId: 'g-browser',
        focusedGroupId: 'g-terminal',
        extraGroupId: 'g-terminal'
      })
    })
    expect(hasHeldWorktreeBrowserPrompt('wt-late')).toBe(true)

    // The late owner's split focus gates the prompt once the page is on screen.
    act(() => setBrowserGuestVisible('hidden', true))
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(true)

    act(() => {
      useAppStore.setState({
        activeGroupIdByWorktree: {
          ...useAppStore.getState().activeGroupIdByWorktree,
          'wt-late': 'g-browser'
        }
      })
    })
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1))
    expect(hasHeldWorktreeBrowserPrompt('wt-late')).toBe(false)
  })

  it('shows a standalone popup prompt immediately without holding behind a hidden opener tab', async () => {
    seedBrowserWorktree({
      worktreeId: 'wt-hidden',
      workspaceId: 'ws-hidden',
      pageId: 'hidden',
      groupId: 'g-hidden',
      focusedGroupId: 'g-hidden'
    })
    showPage('hidden', false)
    const { confirm, respondPagePrompt, sendRequest } = mountPromptHarness()

    sendRequest({
      requestId: 'request-popup',
      kind: 'site-permission',
      details: { origin: 'https://popup.example', permissions: ['notifications'] }
    })

    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(hasHeldBrowserPagePrompt('hidden')).toBe(false)
    expect(hasHeldWorktreeBrowserPrompt('wt-hidden')).toBe(false)
    expect(respondPagePrompt).toHaveBeenCalledWith({
      requestId: 'request-popup',
      answer: 'allow'
    })
  })
})
