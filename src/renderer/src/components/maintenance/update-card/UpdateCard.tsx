import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangelogData } from '../../../../../shared/updater/update-status-types'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { agentCliUpdateBusy } from '#shared/agent-launch/installation/agent-cli-update-runs'
import { Card } from '../../ui/card'
import { useTranslate } from '@/i18n/use-translate'
import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import { UpdateCardStateContent } from './UpdateCardStateContent'
import { buildUpdateCardErrorModel } from './update-card-error-model'
import { useShallow } from '@/store/shallow'
import { useWindowSupportsStatusBar } from '@/lib/workspace/ownership/window-ownership-client'
import { resolveAutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import { withoutDownloadTicks } from './AppUpdateProgress'
import {
  sameUpdateTarget,
  type RetainedUpdateTarget
} from '@/store/slices/ui/retained-update-target'
import { getUpdateCardAriaLabel, isUpdateCardVisible } from './update-card-visibility'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

const isLocalAgentCliBusy = (agentCliUpdates: AppState['agentCliUpdates']): boolean => {
  const runs = agentCliUpdates.get('')?.runs
  return runs ? Object.values(runs).some((run) => agentCliUpdateBusy({ run: run ?? null })) : false
}

export function UpdateCard(): React.JSX.Element | null {
  const t = useTranslate()
  const status = useAppStoreKey('updateStatus', useShallow(withoutDownloadTicks))
  const changelog: ChangelogData | null = useAppStoreKey('updateChangelog')
  const updateUserInitiatedCycle = useAppStoreKey('updateUserInitiatedCycle')
  const dismissedVersion = useAppStoreKey('dismissedUpdateVersion')
  const openRequest = useAppStoreKey('updateCardOpenRequest')
  const collapsed = useAppStoreKey('updateCardCollapsed')
  const readyCardVisible =
    status.state === 'downloaded' &&
    !status.installing &&
    !status.teamRestart &&
    (Boolean(status.requiredByTeam) || !collapsed)
  const localCliBusy = useAppStoreKeyWhen(
    readyCardVisible,
    'agentCliUpdates',
    isLocalAgentCliBusy,
    false
  )
  const installFailure = useAppStoreKey('updateInstallFailure')
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const statusBarShown = useWindowSupportsStatusBar() && statusBarVisible
  // With automatic updates off, Update also restarts once this download is done.
  const restartTarget = useRef<RetainedUpdateTarget | null>(null)
  const exitTimerRef = useRef<number | null>(null)
  const installError = installFailure?.message ?? null
  const requestInstall = appStoreActions.requestUpdateInstall
  const [compatibilityRelaunching, setCompatibilityRelaunching] = useState(false)
  const [compatibilitySetupError, setCompatibilitySetupError] = useState<string | null>(null)
  const [autoDismissed, setAutoDismissed] = useState(false)
  const [closingRequest, setClosingRequest] = useState<number | null>(null)
  const exiting = closingRequest === openRequest
  const isLocalBuild = status.source === 'local'
  const versionRef = useRef<string | null>(null)
  if ('version' in status && status.version) {
    versionRef.current = status.version
  } else if (
    status.state === 'checking' ||
    status.state === 'idle' ||
    status.state === 'not-available'
  ) {
    versionRef.current = null
  }
  const prevStateRef = useRef(status.state)
  if (status.state !== prevStateRef.current) {
    prevStateRef.current = status.state
    if (autoDismissed) {
      setAutoDismissed(false)
    }
    setClosingRequest(null)
  }

  const shouldAutoDismissLatest =
    status.state === 'not-available' && 'userInitiated' in status && Boolean(status.userInitiated)
  useEffect(() => {
    if (!shouldAutoDismissLatest) {
      return
    }
    const timer = window.setTimeout(() => setAutoDismissed(true), 3000)
    return () => window.clearTimeout(timer)
  }, [shouldAutoDismissLatest])
  useEffect(() => {
    const target = restartTarget.current
    if (!target) {
      return
    }
    const sameTarget = sameUpdateTarget(target, status)
    if (sameTarget && (status.state === 'available' || status.state === 'downloading')) {
      return
    }
    restartTarget.current = null
    if (
      sameTarget &&
      status.state === 'downloaded' &&
      !status.installing &&
      !status.automaticDownload &&
      !status.requiredByTeam &&
      !status.requiredByOrca &&
      !status.teamRestart &&
      resolveAutomaticUpdateMode(useAppStore.getState().settings) === 'off' &&
      !isLocalAgentCliBusy(useAppStore.getState().agentCliUpdates)
    ) {
      requestInstall()
    }
  }, [status, requestInstall])

  const prefersReducedMotion = usePrefersReducedMotion()
  const clearExitTimer = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
  }, [])
  const cardRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) {
        clearExitTimer()
      }
    },
    [clearExitTimer]
  )
  const cachedVersion = versionRef.current
  if (
    !isUpdateCardVisible({
      status,
      dismissedVersion,
      updateUserInitiatedCycle,
      installFailure,
      statusBarShown,
      autoDismissed,
      collapsed
    })
  ) {
    return null
  }

  const handleUpdate = (): void => {
    // Linux checks the package manager before publishing download progress.
    if (restartTarget.current) {
      return
    }
    const { settings, updateStatus } = useAppStore.getState()
    const target =
      cachedVersion && resolveAutomaticUpdateMode(settings) === 'off'
        ? { version: cachedVersion, source: status.source }
        : null
    restartTarget.current = target
    void window.api.updater.download().then(
      () => {
        // Main publishes the start before replying. A refused request must not arm a later download.
        if (
          restartTarget.current === target &&
          useAppStore.getState().updateStatus === updateStatus
        ) {
          restartTarget.current = null
        }
      },
      () => {
        if (restartTarget.current === target) {
          restartTarget.current = null
        }
      }
    )
  }
  const handleEnableHttp1Compatibility = (): void => {
    if (compatibilityRelaunching) {
      return
    }
    setCompatibilityRelaunching(true)
    setCompatibilitySetupError(null)
    void window.api.settings
      .set({ electronHttp1CompatibilityMode: true })
      .then(() => window.api.app.relaunch())
      .catch((error) => {
        const message = readIpcErrorDetail(error) ?? String(error)
        console.error('[updates] failed to enable HTTP/1.1 compatibility:', error)
        setCompatibilitySetupError(
          t(
            'auto.components.UpdateCard.compatibilityModeFailed',
            'Could not enable compatibility mode. {{message}}',
            { message }
          )
        )
        setCompatibilityRelaunching(false)
      })
  }
  const handleReadyRestart = (): void => {
    if (localCliBusy || isLocalAgentCliBusy(useAppStore.getState().agentCliUpdates)) {
      return
    }
    requestInstall()
  }
  const errorCard = buildUpdateCardErrorModel(
    {
      status,
      isLocalBuild,
      cachedVersion,
      installError,
      compatibilityRelaunching,
      compatibilitySetupError,
      onChooseLocalBuild: () => void window.api.updater.check({ localBuild: true }),
      onEnableHttp1Compatibility: handleEnableHttp1Compatibility,
      onRetryDownload: handleUpdate,
      onRecheck: () => void window.api.updater.check({ includePrerelease: false }),
      onInstallRetry: () => requestInstall(),
      // Resolves once quit is requested; a cancelled quit leaves this recovery in place.
      onQuitToInstall: () => void window.api.app.quit().catch(console.error)
    },
    t
  )
  const linuxPackageRecovery =
    status.state === 'error' && status.recovery?.kind === 'linux-package-install'
      ? { recovery: status.recovery, diagnostic: updaterMessageText(status) }
      : null
  const closeCard = (): void => {
    setClosingRequest(null)
    const { updateStatus, dismissUpdate, setUpdateCardCollapsed, updateCardOpenRequest } =
      useAppStore.getState()
    // A newer offer may have replaced this one while it was leaving.
    if (
      updateCardOpenRequest !== openRequest ||
      updateStatus.state !== status.state ||
      !sameUpdateTarget(updateStatus, status)
    ) {
      return
    }
    if (
      status.state === 'downloading' ||
      status.state === 'downloaded' ||
      status.state === 'error'
    ) {
      setUpdateCardCollapsed(true)
    } else {
      dismissUpdate()
    }
  }
  const handleClose = (): void => {
    if (prefersReducedMotion) {
      closeCard()
      return
    }
    setClosingRequest(openRequest)
    clearExitTimer()
    exitTimerRef.current = window.setTimeout(closeCard, 220)
  }
  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Escape' || (status.state === 'downloaded' && status.requiredByTeam)) {
      return
    }
    event.preventDefault()
    handleClose()
  }

  const cardContent = (
    <UpdateCardStateContent
      status={status}
      changelog={changelog}
      errorCard={errorCard}
      linuxPackageRecovery={linuxPackageRecovery}
      isLocalBuild={isLocalBuild}
      localCliBusy={localCliBusy}
      onUpdate={handleUpdate}
      onInstallRetry={() => requestInstall()}
      onReadyRestart={handleReadyRestart}
      onClose={handleClose}
    />
  )

  if (
    status.state === 'downloaded' &&
    !status.installing &&
    status.teamRestart?.phase === 'countdown'
  ) {
    return cardContent
  }

  return (
    <Card
      ref={cardRootRef}
      size="notice"
      role="complementary"
      aria-label={getUpdateCardAriaLabel(status, t)}
      aria-live="polite"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="relative"
      data-update-card-motion={prefersReducedMotion ? undefined : exiting ? 'exit' : 'enter'}
    >
      {cardContent}
    </Card>
  )
}
