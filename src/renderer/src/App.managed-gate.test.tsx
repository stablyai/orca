// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from './store'

const keybindingMountSpy = vi.fn()
const keybindingUnmountSpy = vi.fn()
const mountOrder: string[] = []

vi.mock('./hooks/app-commands/use-global-keybindings', () => ({
  useGlobalKeybindings: () => {
    useEffect(() => {
      keybindingMountSpy()
      mountOrder.push('global-keybindings')
      return () => {
        keybindingUnmountSpy()
      }
    }, [])
  }
}))

vi.mock('./components/orca-profiles/ManagedSignInGate', () => ({
  ManagedSignInGate: () => <div data-testid="managed-signin-gate-stub" />
}))
vi.mock('./components/plugins/dialogs/PluginUpdateReviewHost', () => ({
  PluginUpdateReviewHost: () => null
}))
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }))
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('./components/dismiss/confirmation/confirmation-dialog', () => ({
  ConfirmationDialogProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('./components/browser-pane/page-prompts/browser-webauthn-account-dialog', () => ({
  BrowserWebAuthnAccountDialog: () => null
}))
vi.mock('./components/browser-pane/page-prompts/browser-extension-install-dialog', () => ({
  BrowserExtensionInstallDialog: () => null
}))
vi.mock('./components/browser-pane/page-prompts/browser-page-prompts', () => ({
  BrowserPagePrompts: () => null
}))
vi.mock('./components/link-actions/link-routing-preference-dialog', () => ({
  LinkRoutingPreferenceDialogProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  )
}))
vi.mock('./components/skills/freshness/SkillFreshnessNudge', () => ({
  SkillFreshnessNudge: () => null
}))
vi.mock('./components/terminal-pane/layout/close/PinnedTabCloseDialog', () => ({
  default: () => null
}))
vi.mock('./components/terminal-pane/layout/close/RunningTerminalCloseDialog', () => ({
  default: function RunningTerminalCloseDialogStub() {
    useEffect(() => {
      mountOrder.push('last-sibling')
    }, [])
    return null
  }
}))
vi.mock(
  './components/sidebar/workspace-creation/base-ref-update/WorktreeBaseFallbackDialog',
  () => ({
    default: () => null
  })
)
vi.mock('./components/provider-accounts/account-switch/AccountSwitchDialog', () => ({
  default: () => null
}))
vi.mock('./attention/unread/UnreadDockBadgeSync', () => ({
  UnreadDockBadgeSync: () => null
}))
vi.mock('./app-shell/AppBackgroundServices', () => ({
  AppBackgroundServices: () => null
}))
vi.mock('./app-shell/AppRootSurfaces', () => ({
  AppRootSurfaces: () => null
}))
vi.mock('./app-shell/AppWorkspaceShell', () => ({
  AppWorkspaceShell: function AppWorkspaceShellStub() {
    useEffect(() => {
      mountOrder.push('workspace-shell')
    }, [])
    return null
  }
}))
vi.mock('./app-shell/chrome/WindowControls', () => ({
  WindowControls: () => null
}))
vi.mock('./app-shell/chrome/use-app-chrome-layout', () => ({
  useAppChromeLayout: () => ({
    activeView: 'workspace',
    creationLayoutActive: false,
    workspaceChromeActive: true,
    collapsedSidebarHeaderWidth: 64
  })
}))
vi.mock('./app-shell/storage/use-app-session-persistence', () => ({
  useAppSessionPersistence: () => {}
}))
vi.mock('./app-shell/use-app-shell-services', () => ({
  useAppShellServices: () => {}
}))
vi.mock('./app-shell/AppShellDeferredServices', () => ({ default: () => null }))
vi.mock('./app-shell/startup/use-app-startup-hydration', () => ({
  useAppStartupHydration: () => {}
}))
vi.mock('./components/native-chat/drafts/native-chat-draft-startup', () => ({
  startNativeChatDraftLoad: () => {}
}))
vi.mock('./lib/workspace/persistence/wsl-move-renderer-store-rewrites', () => ({
  runWslMoveRendererStoreRewrites: () => Promise.resolve()
}))
vi.mock('./lib/workspace/persistence/wsl-drive-unc-renderer-store-rewrites', () => ({
  runWslDriveUncRendererStoreRewrites: () => Promise.resolve()
}))
vi.mock('./app-shell/appearance/use-document-appearance', () => ({
  useDocumentAppearance: () => {}
}))
vi.mock('./components/floating-terminal/workspace/use-floating-workspace-panel', () => ({
  useFloatingWorkspacePanel: () => ({
    open: false,
    visibleTabCount: 0,
    openMaximized: () => {},
    setOpenWithFocus: () => {},
    cancelReturnFocusFrame: () => {}
  })
}))
vi.mock('./app-shell/startup/use-onboarding-and-feature-tips', () => ({
  useOnboardingAndFeatureTips: () => ({ applyStartupOnboardingState: () => {} })
}))
vi.mock('./app-shell/storage/use-persisted-ui-writer', () => ({
  usePersistedUIWriter: () => {}
}))
vi.mock('./runtime/sync-runtime-graph/use-runtime-graph-sync', () => ({
  useRuntimeGraphSync: () => {}
}))
vi.mock('./app-shell/chrome/use-window-visibility-effects', () => ({
  useWindowVisibilityEffects: () => {}
}))
vi.mock('./components/workspace-space/SpaceWindowStatePublisher', () => ({
  SpaceWindowStatePublisher: () => null
}))
vi.mock('./components/plain-ssh-terminal/PlainSshTerminalPanels', () => ({
  PlainSshTerminalPanels: () => null
}))
vi.mock('./components/plugins/view/PluginShotReplayMount', () => ({
  PluginShotReplayMount: () => null
}))
vi.mock('./components/native-chat/selection-quotes/AddToChatPointMenuHost', () => ({
  AddToChatPointMenuHost: () => null
}))
vi.mock('./lib/workspace/activation/active-worktree-removal-successor', () => ({
  installActiveWorktreeRemovalSuccessor: () => () => {}
}))

import App from './App'

describe('App global keybindings behind ManagedSignInGate', () => {
  const originalApi = window.api

  beforeEach(() => {
    keybindingMountSpy.mockClear()
    keybindingUnmountSpy.mockClear()
    mountOrder.length = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies window.api.orcaProfiles.initialManagedDevice read by App.
    window.api = {
      ...originalApi,
      orcaProfiles: {
        ...originalApi?.orcaProfiles,
        initialManagedDevice: true
      }
    } as typeof window.api
    useAppStore.setState({ orcaProfileAuthStatus: null })
  })

  afterEach(() => {
    cleanup()
    window.api = originalApi
  })

  it('does not mount useGlobalKeybindings while managedAuthBlocked is true and unmounts it on re-block', () => {
    render(<App />)
    expect(keybindingMountSpy).not.toHaveBeenCalled()

    act(() => {
      useAppStore.setState({
        orcaProfileAuthStatus: {
          activeProfileId: 'profile-1',
          persistence: 'encrypted',
          state: 'connected',
          configured: true,
          managedGate: {
            managed: true,
            blocked: false,
            source: 'macos-mdm',
            offlineGraceHours: 72
          }
        }
      })
    })
    expect(keybindingMountSpy).toHaveBeenCalledTimes(1)
    expect(keybindingUnmountSpy).not.toHaveBeenCalled()
    // Key owners run in registration order: the global handler must register after every other subtree.
    expect(mountOrder).toEqual(['workspace-shell', 'last-sibling', 'global-keybindings'])

    act(() => {
      useAppStore.setState({
        orcaProfileAuthStatus: {
          activeProfileId: 'profile-1',
          persistence: 'none',
          state: 'local',
          configured: true,
          managedGate: {
            managed: true,
            blocked: true,
            reason: 'sign-in-required',
            source: 'macos-mdm',
            offlineGraceHours: 72
          }
        }
      })
    })
    expect(keybindingUnmountSpy).toHaveBeenCalledTimes(1)
  })
})
