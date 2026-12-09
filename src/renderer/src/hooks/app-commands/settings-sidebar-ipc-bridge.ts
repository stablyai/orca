import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { tryFocusActiveBrowserAddressBar } from '@/components/browser-pane/assemble-chrome/address-bar/focus-active-browser-address-bar'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/components/floating-terminal/workspace/floating-workspace-open-intent'
import { subscribeToUnpairedDeviceAuthNotification } from '../../components/mobile/pairing/unpaired-device-auth-notification'
import { subscribeToDesktopPairingNotifications } from '../../components/mobile/pairing/desktop-pairing-notification-subscription'
import { showDesktopPairingNotificationToast } from '../../components/mobile/pairing/DesktopPairingNotificationToast'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { useAppStore } from '../../store/index'
import { showWorkspaceListThen } from '../../components/app-rail/app-rail-navigation'
import { openPluginInstallLink } from '../../store/plugins/navigation/plugin-preview-request'
import { emitProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { requestMobileQrAutoGenerate } from '@/components/settings/mobile/pairing/mobile-qr-auto-generate'

function getShortcutPlatform(): NodeJS.Platform {
  if (navigator.userAgent.includes('Mac')) {
    return 'darwin'
  }
  if (navigator.userAgent.includes('Windows')) {
    return 'win32'
  }
  return 'linux'
}

let deferredMobilePairingUnsub: (() => void) | null = null
let mobilePairingOpenSeq = 0
let mountedMobilePairingBridgeCount = 0

function clearDeferredMobilePairing(): void {
  deferredMobilePairingUnsub?.()
  deferredMobilePairingUnsub = null
}

function openMobilePairingFromMain(environmentId?: string, resumedSeq?: number): void {
  clearDeferredMobilePairing()
  const seq = resumedSeq ?? ++mobilePairingOpenSeq
  const store = useAppStore.getState()
  const requested = environmentId?.trim()
  if (
    requested &&
    requested !== 'local' &&
    !store.runtimeEnvironmentCatalogSettled &&
    store.runtimeEnvironments.length === 0
  ) {
    if (mountedMobilePairingBridgeCount <= 0) {
      return
    }
    deferredMobilePairingUnsub = useAppStore.subscribe((state) => {
      if (seq !== mobilePairingOpenSeq || mountedMobilePairingBridgeCount <= 0) {
        clearDeferredMobilePairing()
        return
      }
      if (state.runtimeEnvironmentCatalogSettled || state.runtimeEnvironments.length > 0) {
        clearDeferredMobilePairing()
        openMobilePairingFromMain(environmentId, seq)
      }
    })
    return
  }
  let matched: string | null = null
  if (requested && requested !== 'local') {
    const exactId = store.runtimeEnvironments.find((env) => env.id === requested)
    if (exactId) {
      matched = exactId.id
    } else {
      const normalized = requested.normalize('NFKC').toLocaleLowerCase()
      const nameMatches = store.runtimeEnvironments.filter(
        (env) => env.name.normalize('NFKC').trim().toLocaleLowerCase() === normalized
      )
      matched = nameMatches.length === 1 ? nameMatches[0].id : requested
    }
  }
  requestMobileQrAutoGenerate(matched ?? 'local')
  store.openSettingsTarget({
    pane: 'mobile',
    repoId: null,
    hostScope: matched ? { kind: 'environment', environmentId: matched } : { kind: 'local' }
  })
  store.openSettingsPage()
}

export function registerSettingsAndSidebarIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onOpenSettings(() => {
      useAppStore.getState().openSettingsPage()
    })
  )

  mountedMobilePairingBridgeCount += 1
  unsubs.push(() => {
    mountedMobilePairingBridgeCount = Math.max(0, mountedMobilePairingBridgeCount - 1)
    queueMicrotask(() => {
      if (mountedMobilePairingBridgeCount === 0) {
        clearDeferredMobilePairing()
      }
    })
  })

  const consumePendingMobilePairing = (): void => {
    const pullSeq = mobilePairingOpenSeq
    const pending = window.api.ui.consumePendingOpenMobilePairing?.()
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((item) => {
          if (item && pullSeq === mobilePairingOpenSeq && mountedMobilePairingBridgeCount > 0) {
            openMobilePairingFromMain(item.environmentId)
          }
        })
        .catch(() => {})
    }
  }

  const unsubscribeOpenMobilePairing = window.api.ui.onOpenMobilePairing?.(({ environmentId }) => {
    if (window.api.ui.consumePendingOpenMobilePairing) {
      consumePendingMobilePairing()
    } else {
      openMobilePairingFromMain(environmentId)
    }
  })
  if (unsubscribeOpenMobilePairing) {
    unsubs.push(unsubscribeOpenMobilePairing)
  }
  consumePendingMobilePairing()

  const unsubscribeOpenSkillShare = window.api.ui.onOpenSkillShare?.((shareId) => {
    useAppStore.getState().openSkillShare(shareId)
  })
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
          useAppStore.getState().openSkillShare(shareId)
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

  unsubs.push(
    subscribeToDesktopPairingNotifications(window.api.mobile, (notification) => {
      const store = useAppStore.getState()
      showDesktopPairingNotificationToast(notification, {
        openSettingsPage: store.openSettingsPage,
        openSettingsTarget: store.openSettingsTarget,
        revokeDevice: window.api.mobile.revokeDevice,
        revokeRuntimeAccess: window.api.mobile.revokeRuntimeAccess
      })
    })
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

  // Why: UI view-state is shared with mobile via ui.set; re-hydrate so mobile changes reflect live in the desktop sidebar.
  unsubs.push(
    window.api.ui.onStateChanged((ui) => {
      useAppStore.getState().hydratePersistedUI(ui, 'sync')
    })
  )

  if (window.api.keybindings) {
    unsubs.push(
      window.api.keybindings.onChanged((snapshot) => {
        useAppStore.getState().setKeybindingSnapshot(snapshot)
      })
    )
  }

  unsubs.push(
    window.api.ui.onToggleLeftSidebar(() => {
      runBuiltInOrReplacement('sidebar.left.toggle', () => {
        if (!showWorkspaceListThen(useAppStore)) {
          useAppStore.getState().toggleSidebar()
        }
      })
    })
  )

  unsubs.push(
    window.api.ui.onToggleRightSidebar((options) => {
      const store = useAppStore.getState()
      if (options?.preferBrowserAddressBar && tryFocusActiveBrowserAddressBar(store)) {
        return
      }
      if (!canShowRightSidebarForView(store.activeView)) {
        return
      }
      runBuiltInOrReplacement('sidebar.right.toggle', () => store.toggleRightSidebar())
    })
  )

  unsubs.push(
    window.api.ui.onToggleWorktreePalette((options) => {
      const store = useAppStore.getState()
      if (store.activeModal === 'worktree-palette') {
        if (!options?.openOnly) {
          store.closeModal()
        }
        return
      }
      store.openModal('worktree-palette')
    })
  )

  unsubs.push(
    window.api.ui.onToggleFloatingTerminal(() => {
      window.dispatchEvent(new CustomEvent(TOGGLE_FLOATING_TERMINAL_EVENT))
    })
  )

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
