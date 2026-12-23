import { assert, beforeEach, describe, expect, it, vi } from 'vitest'

// Why: the real selectWorkspace against a fake two-window registry, so the test sees which window a click raises.
const { windows, revealed, ownerOfTab, crashed } = vi.hoisted(() => {
  const revealed: string[] = []
  const makeWindow = (key: string) => ({
    key,
    isDestroyed: () => false,
    focus: () => {},
    moveTop: () => {},
    webContents: { send: vi.fn(), isDestroyed: () => false, isLoadingMainFrame: () => false }
  })
  const windows = { main: makeWindow('main'), 'tab-1': makeWindow('tab-1') }
  // The terminal tab "tab-T" was moved to its own window; every other tab stays in main.
  const ownerOfTab = vi.fn((_ws: string, tabId: string | null | undefined) =>
    tabId === 'tab-T' ? 'tab-1' : 'main'
  )
  return { windows, revealed, ownerOfTab, crashed: new Set<string>() }
})

vi.mock('electron', () => ({ app: { focus: vi.fn() } }))
vi.mock('../../window/app-window-routing', () => ({ ownerOfTab }))
vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: (key: keyof typeof windows) =>
    windows[key] ? { window: windows[key] } : undefined,
  isAppWindowRendererCrashed: (entry: { window: { key: string } }) => crashed.has(entry.window.key)
}))
vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: (window: { key: string }) => revealed.push(window.key)
}))
vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => false
}))
vi.mock('../../runtime/window-ownership/workspace-identity-resolution', () => ({
  workspaceIdentityFor: (worktreeId: string) => worktreeId
}))

const { openNotificationClickRoute, resolveNotificationClickRoute } =
  await import('./notification-click-route')

const worktreeId = 'repo-1::/repos/app/feature'
const leaf = '0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b'

async function click(paneKey: string | undefined): Promise<void> {
  const route = resolveNotificationClickRoute(worktreeId, paneKey, false)
  assert(route, 'a repo workspace click always has a route')
  await openNotificationClickRoute(route)
}

function sentChannels(key: keyof typeof windows): string[] {
  return windows[key].webContents.send.mock.calls.map(([channel]) => channel)
}

function activatePayload(key: keyof typeof windows): unknown {
  return windows[key].webContents.send.mock.calls.find(
    ([channel]) => channel === 'ui:activateWorktree'
  )?.[1]
}

describe('a notification click for a terminal tab in its own window', () => {
  beforeEach(() => {
    revealed.length = 0
    crashed.clear()
    windows.main.webContents.send.mockClear()
    windows['tab-1'].webContents.send.mockClear()
    ownerOfTab.mockClear()
  })

  it('raises the tab window and focuses the terminal there', async () => {
    await click(`tab-T:${leaf}`)
    expect(revealed).toEqual(['tab-1'])
    expect(windows['tab-1'].webContents.send).toHaveBeenCalledWith(
      'ui:focusTerminal',
      expect.objectContaining({ tabId: 'tab-T', leafId: leaf, worktreeId })
    )
    expect(activatePayload('tab-1')).toEqual({ repoId: 'repo-1', worktreeId })
    expect(sentChannels('main')).toEqual([])
  })

  it("falls back to the workspace's window when the tab window has crashed", async () => {
    crashed.add('tab-1')
    await click(`tab-T:${leaf}`)
    expect(revealed).toEqual(['main'])
    expect(sentChannels('main')).toEqual([
      'ui:activateWorktree',
      'ui:dismissWorkspaceOverlays',
      'ui:focusTerminal'
    ])
    expect(sentChannels('tab-1')).toEqual([])
  })

  // Why: a tabId in ui:activateWorktree makes the renderer reveal that tab, which refocuses its
  // previously active leaf and, for the active worktree, skips the sidebar reveal.
  it('still goes to main for a tab main holds, keeping focus on the notified split leaf', async () => {
    await click(`tab-M:${leaf}`)
    expect(revealed).toEqual(['main'])
    expect(ownerOfTab).toHaveBeenLastCalledWith(worktreeId, 'tab-M')
    expect(sentChannels('main')).toEqual([
      'ui:activateWorktree',
      'ui:dismissWorkspaceOverlays',
      'ui:focusTerminal'
    ])
    expect(activatePayload('main')).toEqual({ repoId: 'repo-1', worktreeId })
    expect(windows.main.webContents.send).toHaveBeenLastCalledWith(
      'ui:focusTerminal',
      expect.objectContaining({ tabId: 'tab-M', leafId: leaf })
    )
    expect(sentChannels('tab-1')).toEqual([])
  })

  it('selects the workspace in its owner window when the notice names no pane', async () => {
    await click(undefined)
    expect(revealed).toEqual(['main'])
    expect(ownerOfTab).toHaveBeenLastCalledWith(worktreeId, undefined)
    expect(sentChannels('main')).toEqual(['ui:activateWorktree', 'ui:dismissWorkspaceOverlays'])
  })
})
