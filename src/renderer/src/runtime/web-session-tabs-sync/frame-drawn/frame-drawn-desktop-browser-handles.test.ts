import { expect, it } from 'vitest'
import type { RuntimeBrowserPlacement } from '../../../../../shared/browser/client-hosting/runtime-browser-placement'
import { ENV, makeSnapshot, makeState, WT } from '../testing/web-session-tabs-sync.test-fixture'
import { adoptFrameDrawnClientHostedBrowserHandles } from './frame-drawn-desktop-browser-handles'

const PAGE = 'page-1'

const onDesktop = (
  browserHostGeneration: number,
  pageHostGeneration: number
): RuntimeBrowserPlacement => ({
  kind: 'client',
  browserHostClientId: 'desktop-a',
  browserHostGeneration,
  pageHostGeneration
})

const published = (placement: RuntimeBrowserPlacement) =>
  makeSnapshot([
    {
      type: 'browser',
      id: PAGE,
      title: 'Docs',
      browserWorkspaceId: PAGE,
      browserPageId: PAGE,
      placement,
      url: 'http://localhost:3000/',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: true
    }
  ])

const tabRow = {
  worktreeId: WT,
  url: 'http://localhost:3000/',
  title: 'Docs',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1
}

// #70299: a lease that returns after its grace is a new generation, and the pane attaches by placement.
it('moves a hosted page to the placement its server gives it when the host returns', () => {
  const state = makeState({
    browserTabsByWorktree: { [WT]: [{ ...tabRow, id: PAGE }] },
    browserPagesByWorkspace: { [PAGE]: [{ ...tabRow, id: PAGE, workspaceId: PAGE }] },
    remoteBrowserPageHandlesByPageId: {
      [PAGE]: {
        environmentId: ENV,
        remotePageId: PAGE,
        placedHere: true,
        placement: onDesktop(1, 1)
      }
    }
  })

  const held: RuntimeBrowserPlacement = {
    kind: 'client',
    browserHostClientId: 'restored-client-host',
    browserHostGeneration: 0,
    pageHostGeneration: 0
  }
  for (const unchanged of [onDesktop(1, 1), held]) {
    expect(adoptFrameDrawnClientHostedBrowserHandles(state, published(unchanged), ENV, WT)).toEqual(
      {}
    )
  }
  expect(
    adoptFrameDrawnClientHostedBrowserHandles(state, published(onDesktop(2, 2)), ENV, WT)
      .remoteBrowserPageHandlesByPageId?.[PAGE]
  ).toMatchObject({
    environmentId: ENV,
    remotePageId: PAGE,
    placedHere: true,
    placement: {
      kind: 'client',
      browserHostClientId: 'desktop-a',
      browserHostGeneration: 2,
      pageHostGeneration: 2
    }
  })
})
