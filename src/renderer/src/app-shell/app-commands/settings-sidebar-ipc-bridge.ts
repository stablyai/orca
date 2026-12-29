import { canShowRightSidebarForView } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { tryFocusActiveBrowserAddressBar } from '@/components/browser-pane/assemble-chrome/address-bar/focus-active-browser-address-bar'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/store/workspaces/floating/floating-workspace-open-intent'
import { isFloatingWorkspacePanelFocused } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { subscribeToUnpairedDeviceAuthNotification } from '@/components/mobile/pairing/unpaired-device-auth-notification'
import { subscribeToDesktopPairingNotifications } from '@/components/mobile/pairing/desktop-pairing-notification-subscription'
import { translate } from '@/i18n/i18n'
import { subscribeHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { toast } from 'sonner'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { reconcileAppRailPreview } from '@/store/slices/ui/app-rail-preview-preferences'
import { openSkillsAfterSettings } from '@/app-shell/window-ownership/open-skills-after-settings'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { showWorkspaceListThen } from '@/components/app-rail/app-rail-navigation'
import { openPluginInstallLink } from '@/store/plugins/navigation/plugin-preview-request'
import { emitProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { registerMobilePairingIpcBridge } from '@/components/settings/mobile/pairing/mobile-qr-auto-generate'
import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'

export function openSettingsFromShortcut(): void {
  useAppStore.getState().openSettingsPage()
}

export function toggleLeftSidebarFromShortcut(): void {
  runBuiltInOrReplacement('sidebar.left.toggle', () => {
    if (!showWorkspaceListThen(useAppStore)) {
      useAppStore.getState().toggleSidebar()
    }
  })
}

export function toggleRightSidebarFromShortcut(options?: {
  preferBrowserAddressBar?: boolean
}): void {
  const store = useAppStore.getState()
  if (options?.preferBrowserAddressBar && tryFocusActiveBrowserAddressBar(store)) {
    return
  }
  if (!canShowRightSidebarForView(store.activeView)) {
    return
  }
  runBuiltInOrReplacement('sidebar.right.toggle', () => store.toggleRightSidebar())
}

export function toggleWorktreePaletteFromShortcut(options?: { openOnly?: boolean }): void {
  const store = useAppStore.getState()
  if (store.activeModal === 'worktree-palette') {
    if (!options?.openOnly) {
      store.closeModal()
    }
    return
  }
  store.openModal('worktree-palette', {
    floatingWorkspaceFocused: isFloatingWorkspacePanelFocused()
  })
}

export function toggleFloatingTerminalFromShortcut(): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_FLOATING_TERMINAL_EVENT))
}

export function registerSettingsAndSidebarIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(window.api.ui.onOpenSettings(openSettingsFromShortcut))
  registerMobilePairingIpcBridge(unsubs)

  const openSkillShare = (shareId: string): void =>
    openSkillsAfterSettings(unsubs, () => appStoreActions.openSkillShare(shareId))
  const unsubscribeOpenSkillShare = window.api.ui.onOpenSkillShare?.(openSkillShare)
  if (unsubscribeOpenSkillShare) {
    unsubs.push(unsubscribeOpenSkillShare)
  }

  // Why: a tray "Settings…" click can fire before this attaches; consume any queued intent (?. guards stale preload).
  void window.api.ui
    .consumePendingOpenSettings?.()
    .then((open) => {
      if (open) {
        useAppStore.getState().openSettingsPage()
      }
    })
    .catch(() => {})

  const pendingSkillShare = window.api.ui.consumePendingSkillShare?.()
  if (pendingSkillShare && typeof pendingSkillShare.then === 'function') {
    void pendingSkillShare
      .then((shareId) => {
        if (shareId) {
          openSkillShare(shareId)
        }
      })
      .catch(() => {})
  }

  unsubs.push(window.api.ui.onOpenPluginInstallLink?.(openPluginInstallLink) ?? (() => {}))
  const pendingPluginLink = window.api.ui.consumePendingPluginInstallLink?.()
  if (pendingPluginLink && typeof pendingPluginLink.then === 'function') {
    void pendingPluginLink
      .then((link) => {
        if (link) {
          openPluginInstallLink(link)
        }
      })
      .catch(() => {})
  }

  unsubs.push(
    window.api.ui.onOpenSetupGuide?.(() => {
      useAppStore.getState().openModal('setup-guide', { telemetrySource: 'help_menu' })
    }) ?? (() => {})
  )

  // Lost-registry auth loops need a visible remedy on either end; main throttles this notice once per session.
  unsubs.push(
    subscribeToUnpairedDeviceAuthNotification(window.api.mobile, () => {
      toast.warning(
        translate(
          'auto.hooks.useIpcEvents.ef223fbb6b',
          'A device tried to connect but is not paired'
        ),
        {
          id: 'unpaired-device-auth-failure',
          description: translate(
            'auto.hooks.useIpcEvents.11992d0337',
            'If this was your phone or another Orca client, re-pair it from Settings → Mobile.'
          ),
          // Why: main emits this recovery path once per session, so it must remain visible until acted on or dismissed.
          duration: Infinity,
          action: {
            label: translate('auto.hooks.useIpcEvents.6573cfe955', 'Open Mobile Settings'),
            onClick: () => {
              const store = useAppStore.getState()
              store.openSettingsTarget({ pane: 'mobile', repoId: null })
              store.openSettingsPage()
            }
          }
        }
      )
    })
  )

  // The toast card loads with the first notice; main already handed each over, so none is dropped.
  const pairingToast = createLazyEventBridge(
    () => import('@/components/mobile/pairing/DesktopPairingNotificationToast'),
    'desktop-pairing-notification-toast'
  )
  unsubs.push(
    subscribeToDesktopPairingNotifications(window.api.mobile, (notification) =>
      pairingToast.runConsumed(({ showDesktopPairingNotificationToast }) => {
        const store = useAppStore.getState()
        showDesktopPairingNotificationToast(notification, {
          openSettingsPage: store.openSettingsPage,
          openSettingsTarget: store.openSettingsTarget,
          revokeDevice: window.api.mobile.revokeDevice
        })
      })
    )
  )

  unsubs.push(
    window.api.ui.onOpenFeatureTour(() => {
      useAppStore.getState().openModal('feature-wall', { source: 'help_menu' })
    })
  )

  // Why: View > Appearance toggles settings in main and broadcasts; merge into the store for an immediate re-render.
  unsubs.push(
    window.api.settings.onChanged((updates) => {
      const store = useAppStore.getState()
      if (!store.settings) {
        return
      }
      const { worktreeVisibilityDefaults, ...activeOwnerUpdates } = updates
      const settingsUpdates = store.settings.activeRuntimeEnvironmentId
        ? activeOwnerUpdates
        : updates
      useAppStore.setState({
        ...(store.appRailPreview
          ? {
              appRailPreview: reconcileAppRailPreview(store, store.appRailPreview, settingsUpdates)
                .appRailPreview
            }
          : {}),
        settings: {
          ...store.settings,
          ...settingsUpdates,
          notifications: {
            ...store.settings.notifications,
            ...updates.notifications
          }
        },
        ...(worktreeVisibilityDefaults
          ? {
              worktreeVisibilityDefaultsByHost: {
                ...store.worktreeVisibilityDefaultsByHost,
                local: worktreeVisibilityDefaults
              }
            }
          : {})
      })
      if ('providerAccountOrder' in updates) {
        emitProviderAccountOrderChanged(LOCAL_EXECUTION_HOST_ID)
      }
      if ('worktreeVisibilityDefaults' in updates) {
        void store.fetchAllWorktrees({ visibilityOwnerHostId: 'local' })
      }
    })
  )

  // Orca Web shows its host's agent launch settings, which other clients can change.
  const servingHost = getActiveWebEnvironmentOrNull()
  if (servingHost) {
    const reread = (): void =>
      void useAppStore.getState().fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
    unsubs.push(
      subscribeHostAgentLaunchSettings(reread),
      subscribeRuntimeHostContactRegained(servingHost.id, reread)
    )
  }

  // Why: UI view-state is shared with mobile via ui.set; re-hydrate so mobile changes reflect live in the desktop sidebar.
  unsubs.push(
    window.api.ui.onStateChanged((ui) => {
      useAppStore
        .getState()
        .hydratePersistedUI(!isMainWindow() ? { ...ui, activeView: 'terminal' } : ui, 'sync')
    })
  )

  if (window.api.keybindings) {
    unsubs.push(
      window.api.keybindings.onChanged((snapshot) => {
        useAppStore.getState().setKeybindingSnapshot(snapshot)
      })
    )
  }

  unsubs.push(window.api.ui.onToggleLeftSidebar(toggleLeftSidebarFromShortcut))
  unsubs.push(window.api.ui.onToggleRightSidebar(toggleRightSidebarFromShortcut))
  unsubs.push(window.api.ui.onToggleWorktreePalette(toggleWorktreePaletteFromShortcut))
  unsubs.push(window.api.ui.onToggleFloatingTerminal(toggleFloatingTerminalFromShortcut))

  if (window.api.ui.onTerminalShortcutCaptured) {
    unsubs.push(
      window.api.ui.onTerminalShortcutCaptured(({ actionId }) => {
        showTerminalShortcutCaptureNotification({
          actionId,
          platform: getShortcutPlatform(),
          keybindings: useAppStore.getState().keybindings
        })
      })
    )
  }
}
