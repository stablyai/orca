import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ServeBrowserTabs } from './serve-browser-tabs'

const WT = 'repo-1::/work/one'
const PAGE = { worktreeId: WT, pageId: 'page-1', url: 'https://example.test/', title: '' }

/** A server (windowless unless told) whose partition main's real layout commands write; `hold` parks the next apply. */
function windowlessServer(windowless = true) {
  let session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  let held: Promise<void> | null = null
  const closedPages: string[] = []
  const serveBrowserTabs = new ServeBrowserTabs({
    backend: () => ({
      createTab: async ({ browserPageId }) => ({ browserPageId: browserPageId ?? '' }),
      closeTab: async (pageId) => {
        closedPages.push(pageId)
      },
      setTabProfile: async () => {},
      ownsTab: () => true
    }),
    windowless: () => windowless,
    livePageIds: () => new Set(),
    savedWorktreeIds: () => [WT],
    session: () => session,
    hostId: () => LOCAL_EXECUTION_HOST_ID,
    save: (_worktreeId, next) => {
      session = next
    },
    applyLayout: async (command: LayoutCommand) => {
      await held
      const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
      const outcome = applyLayoutCommand(loaded.layout, command, {
        mintId: randomUUID,
        mintLeafId: randomUUID,
        now: Date.now
      })
      if (!outcome.ok) {
        return outcome
      }
      session = saveWorkspaceLayout({ ...loaded, layout: outcome.model })
      return { ok: true as const, result: outcome.result }
    }
  })
  const hold = () => {
    let release = () => {}
    held = new Promise<void>((resolve) => {
      release = resolve
    })
    return () => {
      held = null
      release()
    }
  }
  const savedTabIds = () => (session.browserTabsByWorktree?.[WT] ?? []).map((tab) => tab.id)
  return { serveBrowserTabs, hold, savedTabIds, closedPages }
}

/** A page start the test settles by hand. */
function manualStart() {
  let settle: (error?: Error) => void = () => {}
  const start = vi.fn(
    () =>
      new Promise<{ browserPageId: string }>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve({ browserPageId: PAGE.pageId }))
      })
  )
  return { start, settle: (error?: Error) => settle(error) }
}

describe('a served page while it starts', () => {
  it('keeps a pending page owned by its opening workspace', async () => {
    const server = windowlessServer()
    const { serveBrowserTabs } = server
    const other = { ...PAGE, worktreeId: 'repo-2::/work/two' }
    const start = async () => ({ browserPageId: PAGE.pageId })
    const release = server.hold()
    const opening = serveBrowserTabs.openThenStart(PAGE, start)
    const foreign = serveBrowserTabs.openThenStart(other, start)
    const lookup = serveBrowserTabs.start(other.worktreeId, PAGE.pageId)
    serveBrowserTabs.closed(other.worktreeId, PAGE.pageId)
    release()
    const results = await Promise.allSettled([opening, foreign, lookup])
    expect(results).toMatchObject([
      { status: 'fulfilled', value: { browserPageId: 'page-1' } },
      { status: 'rejected', reason: { code: 'browser_tab_not_found' } },
      { status: 'fulfilled', value: false }
    ])
    expect(server.savedTabIds()).toEqual(['page-1'])
  })

  it('starts once for every caller, who all see it run', async () => {
    const server = windowlessServer()
    const { start, settle } = manualStart()
    const first = server.serveBrowserTabs.openThenStart(PAGE, start)
    const second = server.serveBrowserTabs.openThenStart(PAGE, start)
    const third = server.serveBrowserTabs.start(WT, PAGE.pageId)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(server.serveBrowserTabs.isStarting(PAGE.pageId)).toBe(true)
    settle()
    await expect(first).resolves.toEqual({ browserPageId: PAGE.pageId })
    await expect(second).resolves.toEqual({ browserPageId: PAGE.pageId })
    await expect(third).resolves.toBe(true)
    expect(start).toHaveBeenCalledTimes(1)
    expect(server.savedTabIds()).toEqual([PAGE.pageId])
  })

  it('fails for every caller when the start fails, and leaves no tab', async () => {
    const server = windowlessServer()
    const { start, settle } = manualStart()
    const first = server.serveBrowserTabs.openThenStart(PAGE, start)
    const second = server.serveBrowserTabs.openThenStart(PAGE, start)
    const third = server.serveBrowserTabs.start(WT, PAGE.pageId)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    settle(new Error('page crashed'))
    await expect(first).rejects.toThrow('page crashed')
    await expect(second).rejects.toThrow('page crashed')
    await expect(third).resolves.toBe(false)
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual([])
  })

  it('cancels for every caller when its tab closes first, and the page stops', async () => {
    const server = windowlessServer()
    const { start, settle } = manualStart()
    const first = server.serveBrowserTabs.openThenStart(PAGE, start)
    const second = server.serveBrowserTabs.openThenStart(PAGE, start)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(server.serveBrowserTabs.closed(WT, PAGE.pageId)).toBe(true)
    settle()
    await expect(first).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    await expect(second).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(server.closedPages).toEqual([PAGE.pageId])
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual([])
  })
  it('cancels when its tab closes while main is still writing it, and never starts', async () => {
    const server = windowlessServer()
    const { start } = manualStart()
    const release = server.hold()
    const opening = server.serveBrowserTabs.openThenStart(PAGE, start)
    expect(server.serveBrowserTabs.isStarting(PAGE.pageId)).toBe(true)
    // Nothing is saved yet to close, so the close is kept for when the write lands.
    server.serveBrowserTabs.closed(WT, PAGE.pageId)
    release()
    await expect(opening).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(start).not.toHaveBeenCalled()
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual([])
  })
})

describe('a desktop-hosted page on a server with its window open', () => {
  it('stops when its tab closes while it starts, though main is still closing the tab', async () => {
    const server = windowlessServer(false)
    const stop = vi.fn(async () => {})
    let release = () => {}
    const opening = server.serveBrowserTabs.openThenStart(
      { ...PAGE, clientHost: { browserHostClientId: 'host-a', savedAt: 1 } },
      async () => {
        // Main's close is parked, so its record still lists the page when the start ends.
        release = server.hold()
        server.serveBrowserTabs.closed(WT, PAGE.pageId)
        return { browserPageId: PAGE.pageId }
      },
      stop
    )
    await expect(opening).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(stop).toHaveBeenCalledWith(PAGE.pageId)
    release()
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual([])
  })
})

describe('closing a served tab', () => {
  it("settles only once main's layout holds the close", async () => {
    const server = windowlessServer()
    await server.serveBrowserTabs.openThenStart(PAGE, async () => ({ browserPageId: PAGE.pageId }))
    const release = server.hold()
    server.serveBrowserTabs.closed(WT, PAGE.pageId)
    const closing = server.serveBrowserTabs.closesSettled().then(() => 'settled')
    // The apply is parked until released, so the close cannot have settled yet.
    expect(await Promise.race([closing, Promise.resolve('pending')])).toBe('pending')
    expect(server.savedTabIds()).toEqual([PAGE.pageId])
    release()
    await closing
    expect(server.savedTabIds()).toEqual([])
  })

  it('does not delete a remaining sibling page when closing the first page of a multi-page tab twice', async () => {
    const server = windowlessServer()
    const clientHost = { browserHostClientId: 'host-a', desktopOnly: true as const, savedAt: 1 }
    await server.serveBrowserTabs.openThenStart(
      { ...PAGE, pageId: 'page-1', clientHost },
      async () => ({ browserPageId: 'page-1' })
    )
    await server.serveBrowserTabs.openThenStart(
      { ...PAGE, pageId: 'page-2', browserTabId: 'page-1', clientHost },
      async () => ({ browserPageId: 'page-2' })
    )

    expect(server.serveBrowserTabs.closed(WT, 'page-1')).toBe(true)
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual(['page-1'])

    // A duplicate close of the already-removed page must not match the tab id and destroy page-2.
    expect(server.serveBrowserTabs.closed(WT, 'page-1')).toBe(false)
    await server.serveBrowserTabs.closesSettled()
    expect(server.savedTabIds()).toEqual(['page-1'])
    expect(server.serveBrowserTabs.savedWorktreeOf('page-2')).toBe(WT)
  })
})
