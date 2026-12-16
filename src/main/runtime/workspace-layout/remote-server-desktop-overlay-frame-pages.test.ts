import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedBrowserPage } from '../../../shared/workspace-session/workspace-session-state-types'
import { withDesktopOverlayPages } from './remote-server-desktop-overlay-frame-pages'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

const ENV = 'env-overlay-pages'
const WS = 'repo::/ws'
const LEAF = '11111111-1111-4111-8111-111111111111'
const OWN = { browserHostClientId: 'host-a', desktopOnly: true as const, savedAt: 1 }

function page(id: string, workspaceId: string, url: string): PersistedBrowserPage {
  return {
    id,
    workspaceId,
    worktreeId: WS,
    url,
    title: url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

/** g-1 holds a terminal; g-2 holds a desktop-only browser tab and a server browser tab. */
function layout(pageIds: Record<string, string[]> = {}): PublishedWorkspaceLayout {
  return {
    worktreeId: WS,
    groups: [
      { id: 'g-1', tabIds: ['term'] },
      { id: 'g-2', tabIds: ['tab-mine', 'tab-server'] }
    ],
    tabs: [
      {
        id: 'term',
        kind: 'terminal',
        entityId: 'term',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF }, panes: [{ leafId: LEAF }] }
      },
      {
        id: 'tab-mine',
        kind: 'browser',
        entityId: 'mine',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null
      },
      {
        id: 'tab-server',
        kind: 'browser',
        entityId: 'server',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: null,
        color: null
      }
    ],
    editorFiles: [],
    browserTabs: [
      { id: 'mine', label: '', pageIds: pageIds.mine ?? ['p-1'], createdAt: 2, clientHost: OWN },
      { id: 'server', label: '', pageIds: ['s-1'], createdAt: 3 }
    ]
  } as PublishedWorkspaceLayout
}

const overlay: PureClientDesktopOverlay = {
  browserPagesByWorkspace: {
    mine: [page('p-1', 'mine', 'https://saved.test/one')],
    server: [page('s-1', 'server', 'https://not-ours.test/')]
  }
}

describe('withDesktopOverlayPages', () => {
  it('attaches the saved pages of desktop-only tabs only, marked local', () => {
    const attached = withDesktopOverlayPages(layout(), overlay)
    expect(Object.keys(attached.browserPagesByWorkspace ?? {})).toEqual(['mine'])
    expect(attached.browserPagesByWorkspace?.mine).toEqual([
      { ...page('p-1', 'mine', 'https://saved.test/one'), browserRuntimeEnvironmentId: null }
    ])
  })

  it('keeps the saved pages the server still lists, in its order, and drops the rest', () => {
    const saved: PureClientDesktopOverlay = {
      browserPagesByWorkspace: {
        mine: [
          page('stale', 'mine', 'https://replaced.test/'),
          page('p-2', 'mine', 'https://saved.test/two'),
          page('p-1', 'mine', 'https://saved.test/one')
        ]
      }
    }
    const attached = withDesktopOverlayPages(layout({ mine: ['p-1', 'p-new', 'p-2'] }), saved)
    expect(attached.browserPagesByWorkspace?.mine?.map((p) => p.id)).toEqual(['p-1', 'p-2'])
  })

  it('attaches nothing when the server lists none of the saved pages', () => {
    const base = layout({ mine: ['p-new'] })
    expect(withDesktopOverlayPages(base, overlay)).toBe(base)
  })

  it('restores the profile this desktop saved for the tab along with its pages', () => {
    const attached = withDesktopOverlayPages(layout(), {
      ...overlay,
      browserTabMetaByWorkspace: {
        mine: { sessionProfileId: 'work', sessionPartition: 'persist:work' },
        server: { sessionProfileId: 'not-ours' }
      }
    })
    const mine = attached.browserTabs.find((tab) => tab.id === 'mine')
    expect(mine?.sessionProfileId).toBe('work')
    expect(mine?.sessionPartition).toBe('persist:work')
    expect(attached.browserTabs.find((tab) => tab.id === 'server')).toEqual(layout().browserTabs[1])
  })

  it('drops pages the server lists for a desktop-only tab this desktop saved nothing for', () => {
    const base = {
      ...layout(),
      browserPagesByWorkspace: {
        mine: [page('p-1', 'mine', 'https://server-chose.test/')],
        server: [page('s-1', 'server', 'https://server.test/')]
      }
    }
    const attached = withDesktopOverlayPages(base, null)
    expect(attached.browserPagesByWorkspace).toEqual({
      server: [page('s-1', 'server', 'https://server.test/')]
    })
  })

  it('leaves the layout untouched without an overlay', () => {
    const base = layout()
    expect(withDesktopOverlayPages(base, null)).toBe(base)
  })
})

describe('a desktop-only tab arriving in another window', () => {
  it('carries its saved pages in the layout that window receives', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const hostId = toRuntimeExecutionHostId(ENV)
    let share: WorkspaceShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    const fanout = new RemoteServerWindowFanout(
      cache,
      (_windowKey, ws) => (ws === workspaceIdentityOf(hostId, WS) ? share : { kind: 'none' }),
      () => {}
    )
    fanout.readDesktopOverlay = () => overlay
    const frames: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({ subscriptionId: 'sub', windowKey: 'win', emit: (f) => frames.push(f) })
    const snap = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS, layout: layout() }]
    })
    if (snap.kind !== 'resync') {
      fanout.fanout(snap)
    }
    // The window draws only the terminal's group: the browser tab is another window's.
    const first = frames[0]
    expect(first?.type).toBe('snapshot')
    if (first?.type === 'snapshot') {
      expect(first.workspaces[0]?.layout.browserPagesByWorkspace).toBeUndefined()
    }

    // The browser tab's group returns to this window.
    share = { kind: 'groups', groupIds: new Set(['g-1', 'g-2']) }
    fanout.publishOwnerChange([workspaceIdentityOf(hostId, WS)])
    const arrived = frames.at(-1)
    expect(arrived?.type).toBe('records')
    const change = arrived?.type === 'records' ? arrived.workspaces[0] : undefined
    expect(change?.change).toBe('layout')
    const pages =
      change?.change === 'layout'
        ? (change as Extract<WorkspaceLayoutRecordChange, { change: 'layout' }>).layout
            .browserPagesByWorkspace
        : undefined
    expect(pages?.mine?.[0]?.url).toBe('https://saved.test/one')
    expect(pages?.mine?.[0]?.browserRuntimeEnvironmentId).toBeNull()
  })
})
