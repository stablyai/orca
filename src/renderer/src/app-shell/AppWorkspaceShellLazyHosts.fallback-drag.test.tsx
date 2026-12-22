// @vitest-environment happy-dom
import type * as LazyModule from '@/app-shell/startup/lazy-with-retry'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const loadControl = vi.hoisted(() => ({ resolve: () => {} }))
const storeControl = vi.hoisted(() => ({ topShare: 0.5, setTopShare: vi.fn() }))

vi.mock('@/app-shell/startup/lazy-with-retry', async (importOriginal) => ({
  ...(await importOriginal<typeof LazyModule>()),
  lazyWithRetry: () => () => null
}))
vi.mock('@/components/right-sidebar/right-sidebar-preload', () => ({
  RightSidebar: {
    isLoaded: () => false,
    load: () =>
      new Promise<void>((resolve) => {
        loadControl.resolve = resolve
      })
  }
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/store/use-app-store-keys', () => {
  const values: Record<string, unknown> = {
    activityBarPosition: 'top',
    activeWorktreeId: 'wt',
    rightSidebarWidth: 350
  }
  const read = (key: string): unknown =>
    key === 'rightSidebarTopShare' ? storeControl.topShare : values[key]
  return {
    useAppStoreKey: (key: string, select?: (value: unknown) => unknown) =>
      select ? select(read(key)) : read(key),
    useAppStoreFields: () => false
  }
})
vi.mock('@/store/index', () => ({ useAppStore: () => 0 }))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    toggleRightSidebar: () => {},
    setRightSidebarTopShare: storeControl.setTopShare,
    setRightSidebarWidth: () => {}
  }
}))
vi.mock('@/store/plugins/capture/plugin-view-capture', () => ({
  usePluginViewCaptureStore: (select: (state: unknown) => unknown) => select({ panelWidth: null })
}))
vi.mock('@/components/right-sidebar/layout/right-sidebar-width', () => ({
  RIGHT_SIDEBAR_MIN_WIDTH: 200,
  selectRightSidebarActivityBarWidth: () => 0,
  selectRightSidebarOccupiedWidth: () => 0,
  clampRightSidebarPanelWidth: (width: number) => width,
  computeMaxRightSidebarPanelWidth: () => 800
}))
vi.mock('@/components/right-sidebar/layout/use-window-width', () => ({
  useWindowWidth: () => 1200
}))
vi.mock('@/components/right-sidebar/activity-bar/use-right-sidebar-activity-items', () => ({
  useRightSidebarActivityBot: () => null,
  useRightSidebarActivityItems: () => ({
    visibleItems: [],
    activeFolderWorkspaceKey: null
  })
}))
vi.mock('@/components/right-sidebar/activity-bar/use-right-sidebar-tab-routing', () => ({
  useRightSidebarTabSelection: () => ({ effectiveTab: 'explorer' })
}))
vi.mock('@/components/right-sidebar/right-sidebar-panel-loaders', () => ({
  preloadRightSidebarPanel: () => {}
}))
vi.mock('@/components/right-sidebar/RightSidebarPanelLoadingState', () => ({
  getRightSidebarTabLabel: () => 'Explorer',
  RightSidebarPanelLoadingState: () => <div data-testid="panel-loading" />
}))
vi.mock('@/components/right-sidebar/layout/right-sidebar-panel-card', () => ({
  RightSidebarPanelCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('@/lib/shared-bot-pending-open', () => ({
  useSharedBotPendingBot: () => null
}))
vi.mock('@/lib/workspace/creation/worktree-creation-surface', () => ({
  selectWorktreeCreationSurfaceShown: () => false
}))
vi.mock('@/components/bots/LazyBotNowProbe', () => ({
  LazyBotNowProbe: () => null
}))
vi.mock('@/components/bots/SharedBotPendingPage', () => ({
  SharedBotPendingPage: () => null
}))
vi.mock('@/components/bots/sharing/bot-share-receive-open', () => ({
  useBotShareReceiveRequest: () => null
}))
vi.mock('@/components/bots/hand-to-bot/hand-to-bot-open', () => ({
  useHandToBotRequest: () => null
}))
vi.mock('@/components/bots/slack/SlackSetupMount', () => ({
  SlackSetupMount: () => null
}))
vi.mock('@/components/bots/discord/DiscordSetupMount', () => ({
  DiscordSetupMount: () => null
}))
vi.mock('@/components/bots/telegram/TelegramSetupMount', () => ({
  TelegramSetupMount: () => null
}))
vi.mock('@/lib/bot-github-install-presence', () => ({
  useGitHubInstallMountWanted: () => false
}))

import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { stackedPanelShare } from '@/components/right-sidebar/layout/use-right-sidebar-panel-resize'
import { RightSidebarLazyHost, RightSidebarLoadingFallback } from './AppWorkspaceShellLazyHosts'

const initialInnerHeight = window.innerHeight

afterEach(() => {
  cleanup()
  storeControl.topShare = 0.5
  storeControl.setTopShare.mockClear()
  setShellHeight(initialInnerHeight)
})

/** Outside a [data-shell-card] the panel sizes itself against the window's height. */
function setShellHeight(height: number): void {
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

const baseLayout = {
  appRailWidth: 0,
  showSidebar: true,
  sidebarOpen: true,
  sidebarWidth: 280,
  rightSidebarOpen: true
}

it('does not keep the loading fallback after a placement change cancels a fallback drag', async () => {
  const host = (stacked: boolean): React.JSX.Element => (
    <RightSidebarLazyHost layout={{ ...baseLayout, rightSidebarStacked: stacked }}>
      <div data-testid="loaded-sidebar" />
    </RightSidebarLazyHost>
  )
  const { container, queryByTestId, rerender } = render(host(true))
  const handle = container.querySelector('[role="separator"]')!
  fireEvent.mouseDown(handle, { clientX: 0, clientY: 300 })
  fireEvent.mouseMove(window, { clientX: 0, clientY: 340 })
  // The press must have started a resize, or the rest of the test passes without any drag to cancel.
  expect(handle.classList.contains('is-dragging')).toBe(true)

  // The window turns landscape mid-drag: the axis changes and the drag is dropped without a mouseup.
  rerender(host(false))
  await act(async () => {
    loadControl.resolve()
  })
  expect(queryByTestId('loaded-sidebar')).not.toBeNull()
})

const fallbackLayout = { appRailWidth: 0, showSidebar: true, sidebarOpen: true, sidebarWidth: 280 }

function renderFallback(stacked: boolean): ReturnType<typeof render> {
  return render(
    <RightSidebarLoadingFallback layout={{ ...fallbackLayout, rightSidebarStacked: stacked }} />
  )
}

function iconMarkup(side: 'right' | 'top'): string {
  const { container, unmount } = render(<SidebarToggleIcon side={side} size={16} />)
  const markup = container.innerHTML
  unmount()
  return markup
}

describe('RightSidebarLoadingFallback toggle icon', () => {
  it('shows the top-panel icon while stacked and the right-panel icon beside the workspace', () => {
    const top = iconMarkup('top')
    const right = iconMarkup('right')
    expect(top).not.toBe(right)
    const stacked = renderFallback(true)
    expect(stacked.getByRole('button', { name: 'Toggle right sidebar' }).innerHTML).toBe(top)
    stacked.unmount()
    const beside = renderFallback(false)
    expect(beside.getByRole('button', { name: 'Toggle right sidebar' }).innerHTML).toBe(right)
  })
})

describe('stacked panel height on the real resize handle', () => {
  it('turns the saved share into pixels between the smallest and largest height', () => {
    setShellHeight(1000)
    const { getByRole, unmount } = renderFallback(true)
    const handle = getByRole('separator')
    expect(handle.getAttribute('aria-orientation')).toBe('horizontal')
    // 1000px shell: 160px at the least, and the workspace keeps 328px, so 672px at the most.
    expect(handle.getAttribute('aria-valuemin')).toBe('160')
    expect(handle.getAttribute('aria-valuemax')).toBe('672')
    expect(handle.getAttribute('aria-valuenow')).toBe('500')
    unmount()

    storeControl.topShare = 0.9
    const tall = renderFallback(true)
    expect(tall.getByRole('separator').getAttribute('aria-valuenow')).toBe('672')
    tall.unmount()

    storeControl.topShare = 0.05
    const short = renderFallback(true)
    expect(short.getByRole('separator').getAttribute('aria-valuenow')).toBe('160')
  })

  it('saves Down and Up as the share of the shell height', () => {
    setShellHeight(1000)
    const { getByRole } = renderFallback(true)
    const handle = getByRole('separator')
    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect(storeControl.setTopShare).toHaveBeenLastCalledWith(0.516)
    fireEvent.keyDown(handle, { key: 'ArrowUp' })
    expect(storeControl.setTopShare).toHaveBeenLastCalledWith(0.484)
    expect(storeControl.setTopShare).toHaveBeenCalledTimes(2)
  })

  it('saves a share the reader keeps when the shell is shorter than the smallest height', () => {
    // The 160px floor is more than a 120px shell, which would read back as a share of 4/3.
    const share = stackedPanelShare(160, 120)
    expect(share).toBeGreaterThan(0)
    expect(share).toBeLessThan(1)
    expect(stackedPanelShare(500, 1000)).toBe(0.5)
  })

  it('caps a saved share at 0.95 of the shell', () => {
    expect(stackedPanelShare(990, 1000)).toBe(0.95)
    expect(stackedPanelShare(950, 1000)).toBe(0.95)
    expect(stackedPanelShare(940, 1000)).toBe(0.94)
  })
})
