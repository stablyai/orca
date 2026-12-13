import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { hostedTabsHiddenBy, withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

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
