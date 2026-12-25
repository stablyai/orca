import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '@/store/slices/browser/pages/browser-page-records'
import * as browserHost from '../../browser/client-hosting/browser-client-host-identity'
import { expectTabFacts } from '../intents/layout-owner-pending-tab-facts'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch
} from './workspace-layout-frame-builds'
import { hostedTabsHiddenBy, withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'

/** A server's workspace holding its own page, desktop A's hosted page, and desktop A's own tab. */
function serverLayout() {
  const { model } = build(testContext(), [
    { type: 'openBrowserTab', workspace: WS, pageId: 'server-page' },
    {
      type: 'openBrowserTab',
      workspace: WS,
      pageId: 'a-hosted-page',
      clientHost: { browserHostClientId: 'host-a', savedAt: 1 }
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      pageId: 'a-own-page',
      clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
    }
  ])
  return publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
}

function drawnPages(hides: 'desktopOnly' | 'everyHosted', ownHostClientId: string) {
  return withoutOtherDesktopsOwnTabs(serverLayout(), ownHostClientId, hides).browserTabs.flatMap(
    (tab) => tab.pageIds ?? []
  )
}

describe('which desktop-hosted browser tabs a frame build draws', () => {
  it("draws desktop A's hosted tab on desktop B from a paired server's frames, not A's own tab", () => {
    const hides = hostedTabsHiddenBy({ kind: 'environment', environmentId: 'server' })
    expect(drawnPages(hides, 'host-b')).toEqual(['server-page', 'a-hosted-page'])
  })

  it("hides every tab another desktop hosts from main's own frames: its client row shows it", () => {
    expect(drawnPages(hostedTabsHiddenBy({ kind: 'local' }), 'host-server')).toEqual([
      'server-page'
    ])
  })
})

describe('a split group another desktop’s own tab alone fills', () => {
  it('goes from the frame, while a genuinely empty split group stays', () => {
    const first = { type: 'openBrowserTab', workspace: WS, pageId: 'server-page' } as const
    const g1 = build(testContext(), [first]).model.workspaces[WS]!.groups[0]!.id
    const { model } = build(testContext(), [
      first,
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'a-own-page',
        groupId: 'a-group',
        split: { besideGroupId: g1, direction: 'right' },
        clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
      },
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty',
        split: { besideGroupId: g1, direction: 'down' }
      }
    ])
    const layout = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
    const drawn = withoutOtherDesktopsOwnTabs(layout, 'host-b')
    expect(drawn.groups.map((group) => group.id)).toEqual(
      layout.groups.map((group) => group.id).filter((id) => id !== 'a-group')
    )
    expect(JSON.stringify(drawn.groupLayout)).not.toContain('a-group')
    expect(JSON.stringify(drawn.groupLayout)).toContain('empty')
  })
})

it('keeps a pending blank tab but does not recreate a closed desktop tab from server placement alone', () => {
  const host = vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-a')
  const store = createTestStore()
  const page = buildBrowserPage('a-own-page', WS, 'about:blank', undefined, null, 'a-own-page')
  const release = expectTabFacts({
    worktreeId: WS,
    tabId: 'a-own-page',
    label: page.title,
    browser: {
      record: buildWorkspaceFromPage(page.workspaceId, WS, page, [page.id]),
      pages: [page]
    }
  })
  const layout = serverLayout()
  const draw = () =>
    workspaceLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly'
    })
  try {
    const first = draw()
    expect(first.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual([
      'server-page',
      'a-hosted-page',
      'a-own-page'
    ])
    store.setState(first)
    release()
    store.setState(draw())
    expect(store.getState().browserPagesByWorkspace['a-own-page']?.[0]?.url).toBe('about:blank')

    // The next server frame still lists the placement after the desktop dropped its page.
    store.setState(store.getInitialState(), true)
    const redrawn = draw()
    expect(redrawn.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
    expect(redrawn.browserPagesByWorkspace?.['a-own-page']).toBeUndefined()

    // Full and workspace builds stay aligned even if an orphaned browserPagesByWorkspace entry lingers.
    store.setState({ browserPagesByWorkspace: { 'a-own-page': [page] } })
    const holds = {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly' as const
    }
    const inc = workspaceLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], holds)
    const full = fullLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], holds)
    expect(inc.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
    expect(full.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
  } finally {
    release()
    host.mockRestore()
  }
})
