// @vitest-environment happy-dom
import type * as LazyModule from '@/app-shell/startup/lazy-with-retry'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const loadControl = vi.hoisted(() => ({ resolve: () => {} }))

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
    rightSidebarTopShare: 0.5,
    rightSidebarWidth: 350
  }
  return {
    useAppStoreKey: (key: string, select?: (value: unknown) => unknown) =>
      select ? select(values[key]) : values[key],
    useAppStoreFields: () => false
  }
})
vi.mock('@/store/index', () => ({ useAppStore: () => 0 }))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    toggleRightSidebar: () => {},
    setRightSidebarTopShare: () => {},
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

import { RightSidebarLazyHost } from './AppWorkspaceShellLazyHosts'

afterEach(cleanup)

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
