import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const REPO = {
  id: 'repo-1',
  path: '/v/view-mode',
  displayName: 'view-mode',
  badgeColor: '',
  addedAt: 0,
  // Known to have no upstream, so attaching the notifier does not start a gh lookup.
  upstream: null
}
const WORKTREE = `${REPO.id}::${REPO.path}/task`
const LEAF = '11111111-1111-4111-8111-111111111111'
const SURFACE = `tab::${LEAF}`

describe('a client view mode switch while a desktop window owns the layout', () => {
  afterEach(() => setRuntimeDesktopSurface(null))

  it('reaches the window, which republishes it to every client', async () => {
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
        getRepos: () => [REPO]
      })
    )
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: () => true,
      hasLiveRenderer: () => true,
      sendToWindow: () => true,
      requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
    })
    runtime.parts.graph.attachWindow(1)
    const setTabViewMode = vi.fn(() => true)
    runtime.parts.window.setNotifier(quietRuntimeNotifier({ setTabViewMode }))
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        { tabId: 'tab', worktreeId: WORKTREE, title: 'claude', activeLeafId: LEAF, layout: null }
      ],
      leaves: [
        {
          tabId: 'tab',
          worktreeId: WORKTREE,
          leafId: LEAF,
          paneRuntimeId: 1,
          ptyId: 'pty-1',
          paneTitle: 'claude'
        }
      ],
      mobileSessionTabs: [
        {
          worktree: WORKTREE,
          publicationEpoch: 'renderer-1',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: SURFACE,
          activeTabType: 'terminal',
          tabs: [
            {
              type: 'terminal',
              id: SURFACE,
              parentTabId: 'tab',
              leafId: LEAF,
              ptyId: 'pty-1',
              title: 'claude',
              isActive: true
            }
          ]
        }
      ]
    })

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(`id:${WORKTREE}`, {
        tabId: SURFACE,
        viewMode: 'chat'
      })
    ).resolves.toEqual({ updated: true })
    expect(setTabViewMode).toHaveBeenCalledWith({
      worktreeId: WORKTREE,
      tabId: 'tab',
      viewMode: 'chat'
    })
  })
})
