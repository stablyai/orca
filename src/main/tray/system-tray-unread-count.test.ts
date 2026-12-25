import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  type NativeMenuItem = { id?: string; click?: () => void }
  const state: {
    deferred: (() => void)[]
    launchHost: 'helper' | 'in-process' | 'off'
    helperInstance: {
      setImage: ReturnType<typeof vi.fn>
      setTitle: ReturnType<typeof vi.fn>
      setToolTip: ReturnType<typeof vi.fn>
      setMenu: ReturnType<typeof vi.fn>
      onUnavailable?: (reason: 'fallback' | 'off') => void
    } | null
    nativeTrayInstance: {
      setImage: ReturnType<typeof vi.fn>
      setTitle: ReturnType<typeof vi.fn>
      setToolTip: ReturnType<typeof vi.fn>
      setContextMenu: ReturnType<typeof vi.fn<(menu: NativeMenuItem[]) => void>>
      on: ReturnType<typeof vi.fn>
      isDestroyed: () => boolean
      destroy: ReturnType<typeof vi.fn>
    } | null
  } = {
    deferred: [],
    launchHost: 'helper',
    helperInstance: null,
    nativeTrayInstance: null
  }
  return state
})

const image = {
  getScaleFactors: () => [1],
  setTemplateImage: vi.fn(),
  addRepresentation: vi.fn(),
  toDataURL: () => '',
  resize: () => image
}

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn((template: unknown) => template) },
  Tray: class {
    setImage = vi.fn()
    setTitle = vi.fn()
    setToolTip = vi.fn()
    setContextMenu = vi.fn()
    on = vi.fn()
    isDestroyed = () => false
    destroy = vi.fn()
    constructor() {
      mocks.nativeTrayInstance = this
    }
  },
  nativeTheme: {
    shouldUseDarkColors: false,
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))
vi.mock('../window/desktop-integration/appkit-scene-mutation', () => ({
  deferAppKitSceneMutation: (fn: () => void) => mocks.deferred.push(fn)
}))
vi.mock('../window/desktop-integration/app-icon', () => ({ createAppIconImage: () => image }))
vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, text: string, params?: Record<string, unknown>) =>
    params ? text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params[k] ?? '')) : text
}))
vi.mock('../menu/app-menu-quit-item', () => ({ quitAndStopAllSessionsMenuText: () => 'Quit' }))
vi.mock('./tray-attention-icon', () => ({
  composeTrayAttentionIcon: () => image,
  tintTrayTemplateForAttention: () => image
}))
vi.mock('./mac-menu-bar-image', () => ({
  createMacAttentionImage: () => image,
  createMacMenuBarImage: () => image,
  stampMacDevBadge: () => image
}))
vi.mock('./mac-menu-bar-tray', () => ({
  waitForMacMenuBarRetirement: () => Promise.resolve(),
  MacMenuBarTray: class {
    setImage = vi.fn()
    setTitle = vi.fn()
    setToolTip = vi.fn()
    setMenu = vi.fn()
    isDestroyed = () => false
    destroy = () => Promise.resolve()
    onUnavailable?: (reason: 'fallback' | 'off') => void
    constructor(
      _image: unknown,
      callbacks: { onUnavailable?: (reason: 'fallback' | 'off') => void } = {}
    ) {
      this.onUnavailable = callbacks.onUnavailable
      mocks.helperInstance = this
    }
  }
}))
vi.mock('./mac-menu-bar-host', () => ({
  awaitMacIconShown: vi.fn(),
  inProcessMenuBarHost: () => 'in-process',
  launchMacMenuBarHost: () => mocks.launchHost,
  markMacIconShown: vi.fn(),
  markMacMenuBarHelperUnavailable: vi.fn(),
  reportMenuBarHost: vi.fn()
}))

const originalPlatform = process.platform

const baseOptions = {
  appIcon: null,
  isDevInstance: false,
  devInstanceLabel: null,
  onOpen: vi.fn(),
  onOpenSettings: vi.fn(),
  onCheckForUpdates: vi.fn(),
  onQuit: vi.fn(),
  installId: 'install'
}

const runDeferred = (): void => {
  for (const fn of mocks.deferred.splice(0)) {
    fn()
  }
}

const currentNativeTray = () => mocks.nativeTrayInstance

afterEach(async () => {
  vi.resetModules()
  mocks.deferred.length = 0
  mocks.helperInstance = null
  mocks.nativeTrayInstance = null
  mocks.launchHost = 'helper'
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

describe('system-tray macOS menu bar unread count', () => {
  it('formats all 4 combinations of working and unread counts as <working>·<unread> with 99+ cap and descriptive tooltip', async () => {
    const {
      formatMenuBarActivityTitle,
      formatMenuBarActivityTooltipSummary,
      formatMenuBarUnreadTitle
    } = await import('./mac-menu-bar-unread-title')
    // Neither -> empty string (never 0·0)
    expect(formatMenuBarActivityTitle({ working: 0, unread: 0 })).toBe('')
    expect(formatMenuBarActivityTitle({ working: -2, unread: Number.NaN })).toBe('')
    expect(formatMenuBarActivityTooltipSummary({ working: 0, unread: 0 })).toBeNull()
    // Unread only -> 0·<unread>
    expect(formatMenuBarActivityTitle({ working: 0, unread: 1 })).toBe('0·1')
    expect(formatMenuBarActivityTitle({ working: 0, unread: 2 })).toBe('0·2')
    expect(formatMenuBarActivityTitle({ working: 0, unread: 99 })).toBe('0·99')
    expect(formatMenuBarActivityTitle({ working: 0, unread: 100 })).toBe('0·99+')
    expect(formatMenuBarUnreadTitle(250)).toBe('0·99+')
    // Working only -> <working>·0
    expect(formatMenuBarActivityTitle({ working: 1, unread: 0 })).toBe('1·0')
    expect(formatMenuBarActivityTitle({ working: 120, unread: 0 })).toBe('99+·0')
    // Both working and unread -> <working>·<unread>
    expect(formatMenuBarActivityTitle({ working: 1, unread: 2 })).toBe('1·2')
    expect(formatMenuBarActivityTitle({ working: 150, unread: 200 })).toBe('99+·99+')
    expect(formatMenuBarActivityTooltipSummary({ working: 1, unread: 2 })).toBe(
      '1 in progress · 2 unread'
    )
  })

  it('syncs <working>·<unread> title, tooltip, and dropdown items from setTrayActivitySnapshot across helper and Electron Tray fallback', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    mocks.launchHost = 'helper'
    const { createSystemTray, setTrayAttention, setTrayActivitySnapshot } =
      await import('./system-tray')
    const { EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT } =
      await import('../../shared/tray/menu-bar-activity-types')
    const onSelectActivityItem = vi.fn()
    const onOpenActivityInbox = vi.fn()

    const bothSnapshot = {
      unreadTotal: 1,
      unread: [
        {
          key: 'pane:chat:hb:0',
          title: 'Home',
          context: 'hb',
          status: 'done' as const,
          target: { kind: 'workspace' as const, worktreeId: 'folder:hb', paneKey: 'chat:hb:0' }
        }
      ],
      workingTotal: 2,
      working: [
        {
          key: 'pane:chat:w1:0',
          title: 'Task 1',
          context: 'cn.devbox',
          status: 'working' as const,
          target: { kind: 'workspace' as const, worktreeId: 'folder:devbox', paneKey: 'chat:w1:0' }
        },
        {
          key: 'pane:chat:w2:0',
          title: 'Task 2',
          context: 'cn.devbox',
          status: 'working' as const,
          target: { kind: 'workspace' as const, worktreeId: 'folder:devbox', paneKey: 'chat:w2:0' }
        }
      ]
    }

    // Pre-creation snapshot survives until tray creation.
    setTrayActivitySnapshot(bothSnapshot)
    runDeferred()

    createSystemTray({
      ...baseOptions,
      onSelectActivityItem,
      onOpenActivityInbox
    })
    expect(mocks.helperInstance?.setTitle).toHaveBeenCalledWith('2·1')
    expect(mocks.helperInstance?.setToolTip).toHaveBeenCalledWith('Orca - 2 in progress · 1 unread')

    // Equal snapshot does not schedule a redundant native menu rebuild.
    setTrayActivitySnapshot({
      ...bothSnapshot,
      unread: [...bothSnapshot.unread],
      working: [...bothSnapshot.working]
    })
    expect(mocks.deferred).toHaveLength(0)

    // Reading the finished item drops unread to 0 -> 2·0 keeps position unambiguous.
    setTrayActivitySnapshot({
      ...bothSnapshot,
      unreadTotal: 0,
      unread: []
    })
    setTrayAttention(true)
    runDeferred()
    expect(mocks.helperInstance?.setTitle).toHaveBeenLastCalledWith('2·0')
    expect(mocks.helperInstance?.setToolTip).toHaveBeenLastCalledWith(
      'Orca - 2 in progress · 0 unread'
    )

    // Falling back to in-process Electron Tray preserves the title and dynamic menu items.
    mocks.helperInstance?.onUnavailable?.('fallback')
    runDeferred()
    expect(mocks.nativeTrayInstance?.setTitle).toHaveBeenCalledWith('2·0', {
      fontType: 'monospacedDigit'
    })
    const fallbackMenu = currentNativeTray()?.setContextMenu.mock.calls.at(-1)?.[0]
    expect(fallbackMenu?.some((item) => item.id === 'working:0')).toBe(true)
    fallbackMenu?.find((item) => item.id === 'working:0')?.click?.()
    expect(onSelectActivityItem).toHaveBeenCalledWith(bothSnapshot.working[0]?.target)

    // Clearing back to empty clears both title and dynamic menu items.
    setTrayActivitySnapshot(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
    runDeferred()
    expect(mocks.nativeTrayInstance?.setTitle).toHaveBeenLastCalledWith('', {
      fontType: 'monospacedDigit'
    })
    const clearedMenu = currentNativeTray()?.setContextMenu.mock.calls.at(-1)?.[0]
    expect(clearedMenu?.[0]?.id).toBe('open')
  })

  it('re-applies remembered counts after macOS menu bar icon hide/show and ignores non-darwin platforms', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    mocks.launchHost = 'in-process'
    const { setMacMenuBarIconVisible, setTrayActivitySnapshot } = await import('./system-tray')

    setMacMenuBarIconVisible(true, baseOptions)
    setTrayActivitySnapshot({
      unreadTotal: 7,
      unread: [],
      workingTotal: 2,
      working: []
    })
    runDeferred()
    expect(mocks.nativeTrayInstance?.setTitle).toHaveBeenLastCalledWith('2·7', {
      fontType: 'monospacedDigit'
    })

    setMacMenuBarIconVisible(false, baseOptions)
    mocks.nativeTrayInstance = null
    setMacMenuBarIconVisible(true, baseOptions)
    expect(currentNativeTray()?.setTitle).toHaveBeenCalledWith('2·7', {
      fontType: 'monospacedDigit'
    })

    // Non-macOS platforms are no-ops.
    vi.resetModules()
    mocks.deferred.length = 0
    mocks.nativeTrayInstance = null
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const winTray = await import('./system-tray')
    winTray.createSystemTray(baseOptions)
    winTray.setTrayActivitySnapshot({
      unreadTotal: 5,
      unread: [],
      workingTotal: 1,
      working: []
    })
    runDeferred()
    expect(currentNativeTray()?.setTitle).not.toHaveBeenCalled()
  })
})
