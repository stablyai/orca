import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import { parseMenuBarActivitySnapshot } from '../../shared/tray/menu-bar-activity-codec'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import {
  MenuBarActivityCoordinator,
  reportMenuBarActivitySnapshot
} from './unread-menu-bar-coordinator'
import type { UnreadDockBadgeWindowRef } from './unread-dock-badge-coordinator'

const trayMocks = vi.hoisted(() => ({
  setTrayUnreadCount: vi.fn(),
  setTrayActivitySnapshot: vi.fn()
}))

vi.mock('../tray/system-tray', () => trayMocks)

afterEach(() => {
  trayMocks.setTrayUnreadCount.mockClear()
  trayMocks.setTrayActivitySnapshot.mockClear()
  resetAppWindowRegistryForTests()
})

const sampleSnapshot = (title: string): MenuBarActivitySnapshot => ({
  unreadTotal: 1,
  unread: [
    {
      key: `pane:${title}`,
      title,
      status: 'needs-you',
      target: {
        kind: 'workspace',
        worktreeId: 'repo-1::/a',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        paneKey: 'tab-1:0'
      }
    }
  ],
  workingTotal: 0,
  working: []
})

function makeFakeWindow(webContentsId: number) {
  const contents = Object.assign(new EventEmitter(), {
    id: webContentsId,
    isDestroyed: () => false,
    isCrashed: () => false
  })
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => false
  })
  return {
    contents,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements every BrowserWindow/WebContents method used by registerAppWindow.
    window: win as unknown as BrowserWindow
  }
}

describe('MenuBarActivityCoordinator', () => {
  it('deduplicates identical snapshots, hands off across windows without flashing empty, and clears when all full windows close', () => {
    let live: UnreadDockBadgeWindowRef[] = [
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
      { windowKey: 'win-2', webContentsId: 2 }
    ]
    const applySnapshot = vi.fn()
    const coordinator = new MenuBarActivityCoordinator({
      getLiveFullWindows: () => live,
      applySnapshot
    })

    const snapA = sampleSnapshot('Task A')
    const snapB = sampleSnapshot('Task B')

    coordinator.reportSnapshot(1, snapA)
    expect(applySnapshot).toHaveBeenCalledTimes(1)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapA)

    // Equal payload from the active driver does not re-apply.
    coordinator.reportSnapshot(1, sampleSnapshot('Task A'))
    expect(applySnapshot).toHaveBeenCalledTimes(1)

    // Secondary report is stored without overriding main.
    coordinator.reportSnapshot(2, snapB)
    expect(applySnapshot).toHaveBeenCalledTimes(1)

    // Main closes: win-2 seamlessly takes over without flashing empty.
    live = [{ windowKey: 'win-2', webContentsId: 2 }]
    coordinator.dropWindow(1)
    expect(applySnapshot).toHaveBeenCalledTimes(2)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapB)

    // Last full window closes: clears menu bar items back to empty.
    live = []
    coordinator.dropWindow(2)
    expect(applySnapshot).toHaveBeenCalledTimes(3)
    expect(applySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
  })

  it('invalidates the main snapshot on reload start and restores it only if the reload cancels without a newer report', () => {
    const live: UnreadDockBadgeWindowRef[] = [
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
      { windowKey: 'win-2', webContentsId: 2 }
    ]
    const applySnapshot = vi.fn()
    const coordinator = new MenuBarActivityCoordinator({
      getLiveFullWindows: () => live,
      applySnapshot
    })

    const snapMain = sampleSnapshot('Main task')
    const snapSecondary = sampleSnapshot('Secondary task')
    const snapFreshMain = sampleSnapshot('Fresh main task')

    coordinator.reportSnapshot(1, snapMain)
    coordinator.reportSnapshot(2, snapSecondary)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapMain)

    // Reload starts on main: secondary takes over immediately instead of keeping stale main state.
    const cancelReload = coordinator.suspendWindowForReload(1)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapSecondary)

    // Aborted navigation restores the surviving main document's snapshot.
    cancelReload()
    expect(applySnapshot).toHaveBeenLastCalledWith(snapMain)

    // If a reload commits and main reports fresh state, a late cancel callback must not overwrite it.
    const cancelSecond = coordinator.suspendWindowForReload(1)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapSecondary)
    coordinator.reportSnapshot(1, snapFreshMain)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapFreshMain)
    cancelSecond()
    expect(applySnapshot).toHaveBeenLastCalledWith(snapFreshMain)
  })

  it('drops a crashed secondary renderer from driving the menu bar even before its BrowserWindow closes', () => {
    const secondaryA = makeFakeWindow(201)
    const secondaryB = makeFakeWindow(202)
    registerAppWindow(secondaryA.window, {
      kind: 'workspace',
      restore: 'none',
      windowKey: 'ws-a'
    })
    registerAppWindow(secondaryB.window, {
      kind: 'workspace',
      restore: 'none',
      windowKey: 'ws-b'
    })

    const snapA = sampleSnapshot('Secondary A')
    const snapB = sampleSnapshot('Secondary B')
    reportMenuBarActivitySnapshot(201, snapA)
    reportMenuBarActivitySnapshot(202, snapB)
    expect(trayMocks.setTrayActivitySnapshot).toHaveBeenLastCalledWith(snapA)

    // Secondary A's renderer crashes while its BrowserWindow remains open: Secondary B must take over.
    secondaryA.contents.emit('render-process-gone')
    expect(trayMocks.setTrayActivitySnapshot).toHaveBeenLastCalledWith(snapB)

    // Secondary B crashes too: menu bar clears to empty instead of keeping stale rows.
    secondaryB.contents.emit('render-process-gone')
    expect(trayMocks.setTrayActivitySnapshot).toHaveBeenLastCalledWith(
      EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
    )
  })

  it('enforces the main-process activity-display preference even when a renderer publishes non-empty activity', () => {
    const live: UnreadDockBadgeWindowRef[] = [{ windowKey: MAIN_WINDOW_KEY, webContentsId: 1 }]
    let enabled = false
    const applySnapshot = vi.fn()
    const coordinator = new MenuBarActivityCoordinator({
      getLiveFullWindows: () => live,
      applySnapshot,
      isEnabled: () => enabled
    })

    const snap = sampleSnapshot('Should stay hidden while off')
    coordinator.reportSnapshot(1, snap)
    expect(applySnapshot).toHaveBeenCalledTimes(1)
    expect(applySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)

    // Turning the preference on allows subsequent snapshots; turning it off clears immediately.
    enabled = true
    coordinator.syncPreference()
    coordinator.reportSnapshot(1, snap)
    expect(applySnapshot).toHaveBeenLastCalledWith(snap)

    enabled = false
    coordinator.syncPreference()
    expect(applySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
  })
})

describe('parseMenuBarActivitySnapshot identifier preservation', () => {
  it('preserves long workspace/pane/bot identifiers verbatim while still clamping display text', () => {
    const longWorktreeId = `repo-1::/${'very-long-workspace-segment/'.repeat(10)}leaf`
    const longPaneKey = `structured-agent-session-${'a'.repeat(180)}:leaf-1`
    const longKey = `pane:${longPaneKey}`
    const longTitle = 'T'.repeat(220)
    const longContext = 'C'.repeat(220)
    const longBotId = `bot-${'b'.repeat(180)}`
    const longHomeKey = `folder:${'h'.repeat(180)}`
    const longSessionId = `sess-${'s'.repeat(180)}`

    expect(longWorktreeId.length).toBeGreaterThan(200)

    const parsed = parseMenuBarActivitySnapshot({
      unreadTotal: 2,
      unread: [
        {
          key: longKey,
          title: longTitle,
          context: longContext,
          status: 'needs-you',
          target: {
            kind: 'workspace',
            worktreeId: longWorktreeId,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            paneKey: longPaneKey,
            isChat: true
          }
        },
        {
          key: `bot:${longBotId}`,
          title: 'Bot row',
          status: 'done',
          target: {
            kind: 'bot',
            botId: longBotId,
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: longHomeKey,
            sessionId: longSessionId
          }
        }
      ],
      workingTotal: 1,
      working: [
        {
          key: 'bad\u0000key',
          title: 'Control char identifier must be rejected',
          status: 'working',
          target: {
            kind: 'workspace',
            worktreeId: 'repo-1::/ok'
          }
        }
      ]
    })

    expect(parsed.unread).toHaveLength(2)
    expect(parsed.unread[0]?.key).toBe(longKey)
    expect(parsed.unread[0]?.title).toHaveLength(160)
    expect(parsed.unread[0]?.context).toHaveLength(160)
    expect(parsed.unread[0]?.target).toEqual({
      kind: 'workspace',
      worktreeId: longWorktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      paneKey: longPaneKey,
      isChat: true
    })
    expect(parsed.unread[1]?.target).toEqual({
      kind: 'bot',
      botId: longBotId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: longHomeKey,
      sessionId: longSessionId
    })
    // Row with control character in routing/dedup identifier is rejected rather than mutated.
    expect(parsed.working).toEqual([])
  })
})
