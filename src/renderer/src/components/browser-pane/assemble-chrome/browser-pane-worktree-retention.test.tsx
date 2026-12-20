// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeBrowserTab } from '@/store/slices/browser/browser-tab.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type * as WorktreeRuntimeOwner from '@/lib/workspace/ownership/worktree-runtime-owner'
import type * as BrowserGuestPaintRetention from '../host-guest/retention/browser-guest-paint-retention'
import type * as BrowserPageMountAdmission from '../host-guest/retention/browser-page-mount-admission'

vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRuntimeOwner>()),
  runtimeEnvironmentIdOrLocalUnlessTwin: () => null
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    focusGroup: vi.fn(),
    updateBrowserPageState: vi.fn(),
    setBrowserPageUrl: vi.fn()
  }
}))
vi.mock('../host-guest/retention/browser-guest-paint-retention', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserGuestPaintRetention>()),
  useBrowserGuestPaintRetention: () => false
}))
vi.mock('../host-guest/retention/browser-page-mount-admission', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserPageMountAdmission>()),
  useBrowserPageMountAdmissions: (pageIds: readonly string[]) => '0'.repeat(pageIds.length),
  useAnyBrowserPageMountAdmission: () => false
}))
vi.mock('@/runtime/browser/ownership/browser-mobile-driver-state', () => ({
  useBrowserDriverForPage: () => ({ kind: 'idle' }),
  useBrowserMobileDrivenPageIds: () => new Set<string>()
}))
vi.mock('@/runtime/browser/ownership/browser-remote-viewer-state', () => ({
  useBrowserRemotelyViewedPageIds: () => new Set<string>()
}))
vi.mock('../host-guest/retention/browser-automation-visibility', () => ({
  useBrowserAutomationVisiblePageIds: () => new Set<string>()
}))
vi.mock('@/components/contextual-tours/use-contextual-tour', () => ({
  useContextualTour: () => {}
}))
vi.mock('@/components/bots/people/use-viewed-teammate-name', () => ({
  useViewedTeammateName: () => null
}))
vi.mock('@/runtime/browser/client-hosting/client-hosted-browser-row-state', () => ({
  useClientHostedBrowserRows: () => [],
  useClientHostedBrowserRowSelection: () => null,
  isClientHostedBrowserRowSelectionLive: () => false
}))
vi.mock('./profile-routing/managed-browser-profile-hold', () => ({
  ManagedBrowserProfileHold: () => null,
  useManagedBrowserProfileStatus: () => null
}))
vi.mock('./profile-routing/ssh-routed-browser-page-gate', () => ({
  SshRoutedBrowserPageGate: ({ children }: { children: (partition: string | null) => ReactNode }) =>
    children(null)
}))
vi.mock('./browser-page-pane', async () => {
  const { createElement } = await import('react')
  return { BrowserPagePane: () => createElement('div', { 'data-testid': 'url-page-probe' }) }
})
vi.mock('../workspace-doc/workspace-doc-page-pane', async () => {
  const { createElement } = await import('react')
  return {
    WorkspaceDocPagePane: () => createElement('div', { 'data-testid': 'doc-preview-probe' })
  }
})
vi.mock('../stream-remote/remote-browser-page-pane', () => ({ RemoteBrowserPagePane: () => null }))
vi.mock('./client-hosted/ClientHostedBrowserPagePane', () => ({
  ClientHostedBrowserPagePane: () => null
}))
vi.mock('./feedback/BrowserMobileDriverOverlay', () => ({ BrowserMobileDriverOverlay: () => null }))
vi.mock('../../tab-group/panel/PaneCard', () => ({
  PaneCard: ({ children }: { children: ReactNode }) => createElement('div', null, children)
}))
vi.mock('../../tab-group/retained-pane/use-tab-group-overlay-frame', () => ({
  useTabGroupOverlayFrame: () => ({})
}))
vi.mock('../extension-side-panel/BrowserExtensionSidePanelDock', () => ({
  BrowserExtensionSidePanelDock: () => null
}))

const { default: BrowserPaneOverlayLayer } = await import('./BrowserPaneOverlayLayer')

const WORKTREE = 'wt-a'
const WORKSPACE = 'ws-1'
const GROUP = 'group-1'
const UNIFIED_TAB = 'unified-1'

function seed(page: {
  id: string
  docLocation?: { kind: 'workspace-doc'; worktreeId: string; filePath: string }
}): void {
  const browserPage: BrowserPage = {
    id: page.id,
    workspaceId: WORKSPACE,
    worktreeId: WORKTREE,
    url: 'about:blank',
    title: 'index.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null,
    ...(page.docLocation ? { docLocation: page.docLocation } : {})
  }
  useAppStore.setState({
    browserTabsByWorktree: {
      [WORKTREE]: [
        makeBrowserTab({
          id: WORKSPACE,
          worktreeId: WORKTREE,
          sessionProfileId: null,
          sessionPartition: null,
          activePageId: page.id,
          pageIds: [page.id],
          url: 'about:blank',
          title: 'index.html',
          docLocation: page.docLocation ?? null
        })
      ]
    },
    browserPagesByWorkspace: { [WORKSPACE]: [browserPage] },
    unifiedTabsByWorktree: {
      [WORKTREE]: [
        makeUnifiedTab({
          id: UNIFIED_TAB,
          worktreeId: WORKTREE,
          entityId: WORKSPACE,
          groupId: GROUP,
          contentType: 'browser'
        })
      ]
    },
    groupsByWorktree: {
      [WORKTREE]: [makeTabGroup({ id: GROUP, worktreeId: WORKTREE, activeTabId: UNIFIED_TAB })]
    },
    activeGroupIdByWorktree: { [WORKTREE]: GROUP }
  })
}

beforeEach(() => {
  Object.assign(window, {
    api: {
      ui: { onBrowserPagePointerDown: () => () => {} },
      browser: {},
      runtime: {}
    }
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('browser pane retention across worktree switches', () => {
  it('keeps a document preview mounted when its worktree becomes inactive', () => {
    seed({
      id: 'page-doc',
      docLocation: { kind: 'workspace-doc', worktreeId: WORKTREE, filePath: '/repo/index.html' }
    })
    const view = render(
      createElement(BrowserPaneOverlayLayer, { worktreeId: WORKTREE, isWorktreeActive: true })
    )
    expect(view.queryByTestId('doc-preview-probe')).not.toBeNull()
    act(() => {
      view.rerender(
        createElement(BrowserPaneOverlayLayer, { worktreeId: WORKTREE, isWorktreeActive: false })
      )
    })
    expect(view.queryByTestId('doc-preview-probe')).not.toBeNull()
  })

  it('unmounts a URL page when its worktree becomes inactive so its guest stays parked', () => {
    seed({ id: 'page-url' })
    const view = render(
      createElement(BrowserPaneOverlayLayer, { worktreeId: WORKTREE, isWorktreeActive: true })
    )
    expect(view.queryByTestId('url-page-probe')).not.toBeNull()
    act(() => {
      view.rerender(
        createElement(BrowserPaneOverlayLayer, { worktreeId: WORKTREE, isWorktreeActive: false })
      )
    })
    expect(view.queryByTestId('url-page-probe')).toBeNull()
  })
})
