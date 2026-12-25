import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  type MenuBarActivitySnapshot,
  type MenuBarActivityTarget
} from '../../shared/tray/menu-bar-activity-types'
import { MenuBarOutput, isMenuBarAction } from './mac-menu-bar-protocol'

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn((template: unknown) => template) },
  Tray: vi.fn(),
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string, params?: Record<string, unknown>) =>
    params
      ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params[k] ?? ''))
      : fallback
}))
vi.mock('../updater/lifecycle/updater-setup-registration', () => ({
  pendingUpdaterSetupRegistration: () => false
}))
vi.mock('../menu/app-menu-quit-item', () => ({
  quitAndStopAllSessionsMenuText: () => ({ label: 'Quit Completely' })
}))

const originalPlatform = process.platform
beforeAll(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
afterAll(() => Object.defineProperty(process, 'platform', { value: originalPlatform }))

describe('macOS menu bar dynamic Unread & Working dropdown', () => {
  it('keeps the menu strictly standard when snapshot is empty', async () => {
    const { buildTrayMenu } = await import('./system-tray-menu')
    const menu = buildTrayMenu(
      {
        appIcon: null,
        isDevInstance: false,
        devInstanceLabel: null,
        installId: null,
        onOpen: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenActivityInbox: vi.fn(),
        onSelectActivityItem: vi.fn(),
        onCheckForUpdates: vi.fn(),
        onQuit: vi.fn()
      },
      null,
      EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
    )
    expect(menu[0]?.id).toBe('open')
    expect(menu.some((item) => item.id === 'open-activity')).toBe(false)
    expect(menu.some((item) => item.id?.startsWith('unread:'))).toBe(false)
    expect(menu.some((item) => item.id?.startsWith('working:'))).toBe(false)
  })

  it('places Unread (with overflow & Open Activity Inbox) then Working above a separator and dispatches clicks', async () => {
    const { buildTrayMenu } = await import('./system-tray-menu')
    const onOpenActivityInbox = vi.fn()
    const onSelectActivityItem = vi.fn()
    const unreadTarget: MenuBarActivityTarget = {
      kind: 'workspace',
      worktreeId: 'repo-1::/auth',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      paneKey: 'tab-1:leaf-1'
    }
    const workingTarget: MenuBarActivityTarget = {
      kind: 'bot',
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: 'folder:bot-1',
      sessionId: 'sess-9'
    }
    const snapshot: MenuBarActivitySnapshot = {
      unreadTotal: 10,
      unread: [
        {
          key: 'pane:tab-1:leaf-1',
          title: 'Fix OAuth callback',
          context: 'auth',
          status: 'needs-you',
          target: unreadTarget
        }
      ],
      workingTotal: 1,
      working: [
        {
          key: 'pane:chat:sess-9:0',
          title: 'DeployBot',
          context: 'Release v2',
          status: 'working',
          target: workingTarget
        }
      ]
    }

    const menu = buildTrayMenu(
      {
        appIcon: null,
        isDevInstance: false,
        devInstanceLabel: null,
        installId: null,
        onOpen: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenActivityInbox,
        onSelectActivityItem,
        onCheckForUpdates: vi.fn(),
        onQuit: vi.fn()
      },
      null,
      snapshot
    )

    expect(
      menu.slice(0, 9).map((entry) => ({
        id: entry.id,
        label: entry.label,
        enabled: entry.enabled,
        type: entry.type
      }))
    ).toEqual([
      { id: undefined, label: 'Unread (10)', enabled: false, type: undefined },
      {
        id: 'unread:0',
        label: 'Fix OAuth callback · auth · Needs you',
        enabled: undefined,
        type: undefined
      },
      { id: undefined, label: '+9 more…', enabled: false, type: undefined },
      { id: 'open-activity', label: 'Open Activity Inbox', enabled: undefined, type: undefined },
      { id: undefined, label: undefined, enabled: undefined, type: 'separator' },
      { id: undefined, label: 'Working (1)', enabled: false, type: undefined },
      {
        id: 'working:0',
        label: 'DeployBot · Release v2 · Working',
        enabled: undefined,
        type: undefined
      },
      { id: undefined, label: undefined, enabled: undefined, type: 'separator' },
      { id: 'open', label: 'Open Orca', enabled: undefined, type: undefined }
    ])

    menu.find((item) => item.id === 'unread:0')?.click?.()
    expect(onSelectActivityItem).toHaveBeenCalledWith(unreadTarget)

    menu.find((item) => item.id === 'working:0')?.click?.()
    expect(onSelectActivityItem).toHaveBeenCalledWith(workingTarget)

    menu.find((item) => item.id === 'open-activity')?.click?.()
    expect(onOpenActivityInbox).toHaveBeenCalledTimes(1)
  })

  it('validates dynamic and static helper protocol action IDs', () => {
    expect(isMenuBarAction('open-activity')).toBe(true)
    expect(isMenuBarAction('unread:0')).toBe(true)
    expect(isMenuBarAction('working:7')).toBe(true)
    expect(isMenuBarAction('unread:99')).toBe(false)
    expect(isMenuBarAction('evil:0')).toBe(false)

    const parser = new MenuBarOutput()
    expect(
      parser.read(
        '{"type":"action","sequence":1,"action":"unread:0"}\n{"type":"action","sequence":2,"action":"open-activity"}\n'
      )
    ).toEqual([
      { type: 'action', sequence: 1, action: 'unread:0' },
      { type: 'action', sequence: 2, action: 'open-activity' }
    ])
  })
})
