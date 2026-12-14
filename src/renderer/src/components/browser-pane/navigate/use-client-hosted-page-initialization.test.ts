// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { ClientHostedBrowserPagePaneProps } from '../describe-page/browser-page-types'
import { useClientHostedPageInitialization } from './use-client-hosted-page-initialization'

const WT = 'wt-ext-focus'
const PLACEMENT = {
  kind: 'client' as const,
  browserHostClientId: 'host-1',
  browserHostGeneration: 1,
  pageHostGeneration: 1
}

function makeProps(
  overrides: Partial<ClientHostedBrowserPagePaneProps> = {}
): ClientHostedBrowserPagePaneProps {
  return {
    browserTab: {
      id: 'page-right',
      workspaceId: 'ws-right',
      worktreeId: WT,
      url: 'https://example.com',
      title: 'Right',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: 'env-1'
    },
    workspaceId: 'ws-right',
    runtimeEnvironmentId: 'env-1',
    worktreeId: WT,
    placement: PLACEMENT,
    isActive: true,
    chromeShortcutScope: 'inactive',
    onUpdatePageState: vi.fn(),
    onSetUrl: vi.fn(),
    ...overrides
  }
}

describe('This-device split focus and activeBrowserPageId ownership (STA-20698)', () => {
  const notifyActiveTabChanged = vi.fn(async () => true)
  const originalApi = window.api

  beforeEach(() => {
    notifyActiveTabChanged.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ...originalApi,
        browser: {
          ...originalApi?.browser,
          notifyActiveTabChanged
        }
      }
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: originalApi
    })
  })

  it('does not overwrite global activeBrowserPageId from an unfocused split and syncs when focused', () => {
    const loadFailureRef = { current: null }
    const { rerender } = renderHook(
      (props: ClientHostedBrowserPagePaneProps) =>
        useClientHostedPageInitialization(props, null, loadFailureRef),
      { initialProps: makeProps({ chromeShortcutScope: 'inactive', isActive: true }) }
    )

    // Group-local isActive in an unfocused split must not steal global activeBrowserPageId.
    expect(notifyActiveTabChanged).not.toHaveBeenCalled()

    // Focusing that split changes chromeShortcutScope to 'focused' and publishes the page.
    rerender(makeProps({ chromeShortcutScope: 'focused', isActive: true }))
    expect(notifyActiveTabChanged).toHaveBeenCalledTimes(1)
    expect(notifyActiveTabChanged).toHaveBeenCalledWith({ browserPageId: 'page-right' })
  })

  it('updates activeBrowserPageId when focusGroup switches between browser splits', () => {
    useAppStore.setState({
      activeWorktreeId: WT,
      activeTabType: 'browser',
      activeBrowserTabId: 'ws-left',
      activeGroupIdByWorktree: { [WT]: 'group-left' },
      groupsByWorktree: {
        [WT]: [
          makeTabGroup({
            id: 'group-left',
            worktreeId: WT,
            tabOrder: ['ut-left'],
            activeTabId: 'ut-left'
          }),
          makeTabGroup({
            id: 'group-right',
            worktreeId: WT,
            tabOrder: ['ut-right'],
            activeTabId: 'ut-right'
          })
        ]
      },
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({
            id: 'ut-left',
            worktreeId: WT,
            groupId: 'group-left',
            contentType: 'browser',
            entityId: 'ws-left'
          }),
          makeUnifiedTab({
            id: 'ut-right',
            worktreeId: WT,
            groupId: 'group-right',
            contentType: 'browser',
            entityId: 'ws-right'
          })
        ]
      },
      browserTabsByWorktree: {
        [WT]: [
          {
            id: 'ws-left',
            worktreeId: WT,
            url: 'https://left.example',
            title: 'Left',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            pageIds: ['page-left'],
            activePageId: 'page-left'
          },
          {
            id: 'ws-right',
            worktreeId: WT,
            url: 'https://right.example',
            title: 'Right',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 2,
            pageIds: ['page-right'],
            activePageId: 'page-right'
          }
        ]
      },
      browserPagesByWorkspace: {
        'ws-left': [
          {
            id: 'page-left',
            workspaceId: 'ws-left',
            worktreeId: WT,
            url: 'https://left.example',
            title: 'Left',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            browserRuntimeEnvironmentId: 'env-1'
          }
        ],
        'ws-right': [
          {
            id: 'page-right',
            workspaceId: 'ws-right',
            worktreeId: WT,
            url: 'https://right.example',
            title: 'Right',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 2,
            browserRuntimeEnvironmentId: 'env-1'
          }
        ]
      }
    })
    useAppStore.getState().setRemoteBrowserPageHandle('page-left', {
      environmentId: 'env-1',
      remotePageId: 'page-left',
      placement: PLACEMENT
    })
    useAppStore.getState().setRemoteBrowserPageHandle('page-right', {
      environmentId: 'env-1',
      remotePageId: 'page-right',
      placement: PLACEMENT
    })

    act(() => {
      useAppStore.getState().focusGroup(WT, 'group-right')
    })
    expect(notifyActiveTabChanged).toHaveBeenLastCalledWith({ browserPageId: 'page-right' })

    act(() => {
      useAppStore.getState().focusGroup(WT, 'group-left')
    })
    expect(notifyActiveTabChanged).toHaveBeenLastCalledWith({ browserPageId: 'page-left' })
  })
})
