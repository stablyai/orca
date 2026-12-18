// @vitest-environment happy-dom
import type * as LazyModule from '@/app-shell/startup/lazy-with-retry'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppChromeLayout } from './chrome/use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from '../components/floating-terminal/workspace/use-floating-workspace-panel'

vi.mock('@/app-shell/startup/lazy-with-retry', async (importOriginal) => ({
  ...(await importOriginal<typeof LazyModule>()),
  lazyWithRetry: () => () => null
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => ({
    activeModal: null,
    pendingWorktreeCreations: {}
  }))
}))
vi.mock('@/store/plugins/capture/plugin-view-capture', () => ({
  usePluginViewCaptureStore: (select: (state: unknown) => unknown) => select({ capturing: false })
}))
vi.mock('@/lib/workspace/creation/pending-worktree-creation', () => ({
  pendingCreationOpensNativeChat: () => false
}))
vi.mock('../components/error-boundaries/RecoverableRenderErrorBoundary', () => ({
  RecoverableRenderErrorBoundary: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock('@/components/bots/sharing/bot-share-receive-open', () => ({
  useBotShareReceiveRequest: () => null
}))
vi.mock('@/components/bots/hand-to-bot/hand-to-bot-open', () => ({
  useHandToBotRequest: () => null
}))
vi.mock('@/components/bots/slack/slack-setup-request', () => ({
  useSlackSetupRequest: () => null
}))
vi.mock('@/components/bots/discord/discord-setup-request', () => ({
  useDiscordSetupRequest: () => null
}))
vi.mock('@/components/bots/telegram/telegram-setup-request', () => ({
  useTelegramSetupRequest: () => null
}))
vi.mock('@/lib/shared-bot-pending-open', () => ({
  useSharedBotPendingBot: () => null
}))
vi.mock('@/components/right-sidebar/visibility/right-sidebar-visibility', () => ({
  showsFloatingRightSidebarToggle: () => false
}))
vi.mock('../components/sidebar/index', () => ({ default: () => null }))
vi.mock('../components/app-rail/AppRail', () => ({ AppRail: () => null }))
vi.mock('@/components/right-sidebar/right-sidebar-preload', () => ({
  RightSidebar: () => <div data-testid="right-sidebar" />
}))
vi.mock('../components/floating-terminal/trigger/FloatingTerminalToggleButton', () => ({
  FloatingTerminalToggleButton: () => <div data-testid="floating-trigger" />
}))
vi.mock('../components/terminal/workbench/TerminalWorkbenchContainer', () => ({
  TerminalWorkbenchContainer: () => null
}))
vi.mock('./chrome/TitlebarLeftControls', () => ({ TitlebarLeftControls: () => null }))
vi.mock('./chrome/AppShellLeftColumn', () => ({ AppShellLeftColumn: () => null }))
vi.mock('./chrome/use-rail-page-focus-recovery', () => ({ useRailPageFocusRecovery: () => {} }))
vi.mock('./chrome/RightSidebarToggle', () => ({ RightSidebarToggle: () => null }))
vi.mock('./chrome/TitlebarMainStrip', () => ({ TitlebarMainStrip: () => null }))

import { AppWorkspaceShell } from './AppWorkspaceShell'

afterEach(cleanup)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed shell reads only these fields.
const layout = {
  activeView: 'terminal',
  hasActiveWorktree: true,
  activePendingCreationId: null,
  creationLayoutActive: false,
  leftTitlebarChromeLayout: { shouldMount: true, isFloating: false },
  stackedSidebarOpen: false,
  shouldMountTerminalWorkbench: false,
  terminalWorkbenchVisible: true,
  showRightSidebarControls: true,
  rightSidebarOpen: true,
  rightSidebarTab: 'explorer'
} as unknown as AppChromeLayout

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields.
const floatingWorkspace = {
  open: false,
  showToggleButton: true,
  setOpenWithFocus: () => {}
} as unknown as FloatingWorkspacePanelState

it('renders the floating workspace trigger outside the isolated content column', () => {
  const { getByTestId, container } = render(
    <AppWorkspaceShell layout={layout} floatingWorkspace={floatingWorkspace} />
  )
  const trigger = getByTestId('floating-trigger')
  expect(getByTestId('right-sidebar')).toBeTruthy()
  expect(container.querySelector('[data-workspace-shell-content]')).not.toBeNull()
  // main.css isolates the content column; the fixed trigger inside it would paint under the right sidebar.
  expect(trigger.closest('[data-workspace-shell-content]')).toBeNull()
})

it('hides the closed floating workspace trigger while Settings is open', () => {
  const { queryByTestId } = render(
    <AppWorkspaceShell
      layout={{ ...layout, activeView: 'settings' }}
      floatingWorkspace={{ ...floatingWorkspace, open: false }}
    />
  )
  expect(queryByTestId('floating-trigger')).toBeNull()
})

it('keeps the floating workspace trigger visible in Settings when the floating panel is open', () => {
  const { getByTestId } = render(
    <AppWorkspaceShell
      layout={{ ...layout, activeView: 'settings' }}
      floatingWorkspace={{ ...floatingWorkspace, open: true }}
    />
  )
  expect(getByTestId('floating-trigger')).toBeTruthy()
})
