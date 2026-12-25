import { useQueuedTabStartupAcknowledgement } from '../mounting/use-queued-tab-startup-acknowledgement'
import { useVisibleTerminalMeasurement } from '../viewport/use-visible-terminal-measurement'
import { useRestoredSessionBannerActions } from '../session-restore/use-restored-session-banner-actions'
import { useTerminalSessionSaveRecovery } from '../errors/use-terminal-session-save-recovery'
import { useTerminalQuickCommandEditor } from '../quick-commands/use-terminal-quick-command-editor'
import { useTerminalLinkRoutingPreference } from '../links/use-terminal-link-routing-preference'
import { useRef } from 'react'
import { useTerminalPaneStoreActions } from './use-terminal-pane-store-actions'

import { useEffectiveMacOptionAsAlt } from '@/lib/keyboard-layout/use-effective-mac-option-as-alt'
import type { MacOptionAsAlt } from '../input/keyboard/terminal-option-shortcut-policy'
import { useSystemPrefersDark } from '../../../hooks/theme/use-system-prefers-dark'
import { useNotificationDispatch } from '../notifications/use-notification-dispatch'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneStartupActions({
  tabSurface,
  paneHost,
  dialogs,
  errors,
  storeActions,
  config,
  launch,
  restoredBanner
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'dialogs'
  | 'errors'
  | 'storeActions'
  | 'config'
  | 'launch'
  | 'restoredBanner'
>) {
  const { onPtyExit, worktreeId } = tabSurface
  const { settings } = config

  const { settleTabStartupCommand } = useQueuedTabStartupAcknowledgement({
    tabSurface,
    storeActions,
    launch
  })

  useVisibleTerminalMeasurement({ tabSurface, errors, launch })
  const { clearSessionRestoredBannerForPane, showRestoredSessionBanner } =
    useRestoredSessionBannerActions({ paneHost, restoredBanner })
  const { openDiskSpaceAnalyzer } = useTerminalSessionSaveRecovery({ errors, storeActions })
  const {
    quickCommandRepoId,
    quickCommandRepoLabel,
    quickCommandGroupId,
    openQuickCommandEditor,
    saveQuickCommand
  } = useTerminalQuickCommandEditor({ tabSurface, dialogs })

  const settingsRef = useRef(settings)
  // Startup callbacks can run before the next effect commit.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  settingsRef.current = settings
  const { requestOpenLinksInAppPreference } = useTerminalLinkRoutingPreference({
    storeActions,
    config,
    settingsRef
  })
  const effectiveMacOptionAsAlt = useEffectiveMacOptionAsAlt(settings?.terminalMacOptionAsAlt)
  const macOptionAsAltRef = useRef<MacOptionAsAlt>(effectiveMacOptionAsAlt)
  // Keyboard listeners need the current preference without a render lag.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  macOptionAsAltRef.current = effectiveMacOptionAsAlt
  const onPtyExitRef = useRef(onPtyExit)
  // PTY teardown may call this ref before passive effects flush.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  onPtyExitRef.current = onPtyExit
  const systemPrefersDark = useSystemPrefersDark()
  const dispatchNotification = useNotificationDispatch(worktreeId)
  const { setCacheTimerStartedAt } = useTerminalPaneStoreActions()

  return {
    bannerActions: {
      clearSessionRestoredBannerForPane,
      showRestoredSessionBanner
    },
    quickCommands: {
      quickCommandRepoId,
      quickCommandRepoLabel,
      quickCommandGroupId,
      openQuickCommandEditor,
      saveQuickCommand
    },
    preferences: {
      settingsRef,
      requestOpenLinksInAppPreference,
      effectiveMacOptionAsAlt,
      macOptionAsAltRef,
      systemPrefersDark
    },
    startupActions: {
      openDiskSpaceAnalyzer,
      settleTabStartupCommand,
      onPtyExitRef,
      dispatchNotification,
      setCacheTimerStartedAt
    }
  }
}
