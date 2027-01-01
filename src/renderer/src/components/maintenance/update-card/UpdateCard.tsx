import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangelogData } from '../../../../../shared/updater/update-status-types'
import type { RetainedUpdateTarget } from '../../../store/slices/ui/retained-update-target'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { agentCliUpdateBusy } from '#shared/agent-launch/installation/agent-cli-update-runs'
import { Card } from '../../ui/card'
import { NoticeCloseButton } from '../../ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import { useKeepChangesCardActive } from '../keep-changes/use-keep-changes-card-active'
import { UpdateCardStateContent } from './UpdateCardStateContent'
import { buildUpdateCardErrorModel } from './update-card-error-model'
import { getUpdateCardAriaLabel, isUpdateCardVisible } from './update-card-visibility'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

const isLocalAgentCliBusy = (agentCliUpdates: AppState['agentCliUpdates']): boolean => {
  const runs = agentCliUpdates.get('')?.runs
  return runs ? Object.values(runs).some((run) => agentCliUpdateBusy({ run: run ?? null })) : false
}

export function UpdateCard(): React.JSX.Element | null {
  const t = useTranslate()
  const status = useAppStoreKey('updateStatus')
  const changelog: ChangelogData | null = useAppStoreKey('updateChangelog')
  const updateUserInitiatedCycle = useAppStoreKey('updateUserInitiatedCycle')
  const dismissedVersion = useAppStoreKey('dismissedUpdateVersion')
  const dismissUpdate = appStoreActions.dismissUpdate
  const collapsed = useAppStoreKey('updateCardCollapsed')
  const readyCardVisible =
    status.state === 'downloaded' &&
    !status.installing &&
    !status.teamRestart &&
    (Boolean(status.requiredByTeam) || !collapsed)
  const canKeepChanges = useAppStoreKey('keepChangesUpdate', (snapshot) => snapshot !== null)
  const keepingChanges = useKeepChangesCardActive()
  const localCliBusy = useAppStoreKeyWhen(
    readyCardVisible,
    'agentCliUpdates',
    isLocalAgentCliBusy,
    false
  )
  const setCollapsed = appStoreActions.setUpdateCardCollapsed
  const reassuranceSeen = useAppStoreKey('updateReassuranceSeen')
  const markReassuranceSeen = appStoreActions.markUpdateReassuranceSeen
  const hasStartedDownload = useRef(false)
  const dismissAnimationTimerRef = useRef<number | null>(null)
  const collapseAnimationTimerRef = useRef<number | null>(null)
  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaLoaded, setMediaLoaded] = useState(false)
  const installTarget = useAppStoreKey('retainedUpdateTarget')
  const [installFailure, setInstallFailure] = useState<{
    target: RetainedUpdateTarget
    message: string
  } | null>(null)
  const installError = installFailure?.target === installTarget ? installFailure.message : null
  const [compatibilityRelaunching, setCompatibilityRelaunching] = useState(false)
  const [compatibilitySetupError, setCompatibilitySetupError] = useState<string | null>(null)
  const [autoDismissed, setAutoDismissed] = useState(false)
  const [exiting, setExiting] = useState(false)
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
  const prevVersionRef = useRef<string | null>(null)
  if (status.state === 'available' && status.version !== prevVersionRef.current) {
    prevVersionRef.current = status.version
    hasStartedDownload.current = false
    setMediaFailed(false)
    setMediaLoaded(false)
  }
  const prevStateRef = useRef(status.state)
  if (status.state !== prevStateRef.current) {
    prevStateRef.current = status.state
    if (autoDismissed) {
      setAutoDismissed(false)
    }
    if (exiting) {
      setExiting(false)
    }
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
  const installRequestPending = useRef(false)
  const requestInstall = useCallback(
    (target: RetainedUpdateTarget | null, options?: { afterDownload: true }): void => {
      if (installRequestPending.current) {
        return
      }
      installRequestPending.current = true
      setInstallFailure(null)
      void window.api.updater
        .quitAndInstall(options)
        .catch((error: unknown) => {
          if (target) {
            setInstallFailure({
              target,
              message: readIpcErrorDetail(error) ?? String(error)
            })
          }
        })
        .finally(() => {
          installRequestPending.current = false
        })
    },
    []
  )
  useEffect(() => {
    // macOS may still finish this download later; that must not restart Orca unasked.
    if (status.state === 'error' && status.messageCode === 'macStagingTimeout') {
      hasStartedDownload.current = false
    }
    if (status.state !== 'downloaded' || !hasStartedDownload.current) {
      return
    }
    hasStartedDownload.current = false
    if (
      !status.installing &&
      !status.automaticDownload &&
      !status.requiredByTeam &&
      !isLocalAgentCliBusy(useAppStore.getState().agentCliUpdates)
    ) {
      requestInstall(installTarget, { afterDownload: true })
    }
  }, [status, installTarget, requestInstall])

  const prefersReducedMotion = usePrefersReducedMotion()
  const clearAnimationTimers = useCallback(() => {
    if (dismissAnimationTimerRef.current !== null) {
      window.clearTimeout(dismissAnimationTimerRef.current)
      dismissAnimationTimerRef.current = null
    }
    if (collapseAnimationTimerRef.current !== null) {
      window.clearTimeout(collapseAnimationTimerRef.current)
      collapseAnimationTimerRef.current = null
    }
  }, [])
  const cardRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) {
        clearAnimationTimers()
      }
    },
    [clearAnimationTimers]
  )
  const cachedVersion = versionRef.current
  if (
    // KeepChangesUpdateCard shows the rest of that update.
    (keepingChanges && status.state === 'available') ||
    !isUpdateCardVisible({
      status,
      dismissedVersion,
      cachedVersion,
      updateUserInitiatedCycle,
      autoDismissed,
      collapsed
    })
  ) {
    return null
  }

  const handleUpdate = (): void => {
    hasStartedDownload.current = true
    if (!reassuranceSeen) {
      markReassuranceSeen()
    }
    void window.api.updater.download()
  }
  const handleKeepChanges = (): void => {
    if (cachedVersion) {
      void window.api.updater.keepChanges
        .act({ type: 'start', version: cachedVersion })
        .catch(console.error)
    }
  }
  const handleClose = (): void => {
    dismissUpdate()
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
  const handleInstallRetry = (): void => requestInstall(installTarget)
  const handleReadyRestart = (): void => {
    if (localCliBusy || isLocalAgentCliBusy(useAppStore.getState().agentCliUpdates)) {
      return
    }
    requestInstall(installTarget)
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
      onInstallRetry: handleInstallRetry,
      // Resolves once quit is requested; a cancelled quit leaves this recovery in place.
      onQuitToInstall: () => void window.api.app.quit().catch(console.error)
    },
    t
  )
  const linuxPackageRecovery =
    status.state === 'error' && status.recovery?.kind === 'linux-package-install'
      ? { recovery: status.recovery, diagnostic: updaterMessageText(status) }
      : null
  const handleDismissWithAnimation = (): void => {
    if (prefersReducedMotion) {
      handleClose()
      return
    }
    setExiting(true)
    if (dismissAnimationTimerRef.current !== null) {
      window.clearTimeout(dismissAnimationTimerRef.current)
    }
    dismissAnimationTimerRef.current = window.setTimeout(() => {
      dismissAnimationTimerRef.current = null
      handleClose()
    }, 150)
  }
  const handleCollapseWithAnimation = (): void => {
    if (prefersReducedMotion) {
      setCollapsed(true)
      return
    }
    setExiting(true)
    if (collapseAnimationTimerRef.current !== null) {
      window.clearTimeout(collapseAnimationTimerRef.current)
    }
    collapseAnimationTimerRef.current = window.setTimeout(() => {
      collapseAnimationTimerRef.current = null
      setCollapsed(true)
      setExiting(false)
    }, 150)
  }
  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Escape' || (status.state === 'downloaded' && status.requiredByTeam)) {
      return
    }
    event.preventDefault()
    if (
      status.state === 'downloading' ||
      status.state === 'downloaded' ||
      status.state === 'error'
    ) {
      handleCollapseWithAnimation()
    } else {
      handleDismissWithAnimation()
    }
  }

  const cardContent = (
    <UpdateCardStateContent
      status={status}
      changelog={changelog}
      errorCard={errorCard}
      linuxPackageRecovery={linuxPackageRecovery}
      isLocalBuild={isLocalBuild}
      hasStartedDownload={hasStartedDownload.current}
      localCliBusy={localCliBusy}
      prefersReducedMotion={prefersReducedMotion}
      mediaFailed={mediaFailed}
      mediaLoaded={mediaLoaded}
      onMediaError={() => setMediaFailed(true)}
      onMediaLoad={() => setMediaLoaded(true)}
      onUpdate={handleUpdate}
      onKeepChanges={canKeepChanges ? handleKeepChanges : undefined}
      onInstallRetry={handleInstallRetry}
      onReadyRestart={handleReadyRestart}
      onDismiss={handleDismissWithAnimation}
      onCollapse={handleCollapseWithAnimation}
    />
  )

  if (status.state === 'downloaded' && status.teamRestart?.phase === 'countdown') {
    return cardContent
  }

  const animationClass = prefersReducedMotion
    ? ''
    : exiting
      ? 'animate-update-card-exit'
      : 'animate-update-card-enter'
  const showReassurance =
    !reassuranceSeen &&
    ((status.state === 'available' && !status.externallyManaged && !status.selfBuilt) ||
      status.state === 'downloading')
  return (
    <div ref={cardRootRef} className="flex flex-col gap-3">
      {showReassurance && (
        <Card size="notice" className={`relative ${animationClass}`}>
          <NoticeCloseButton
            label={t('auto.components.UpdateCard.7274ef6e59', 'Dismiss tip')}
            onClick={markReassuranceSeen}
          />
          <div className="p-3">
            <p className="text-xs text-muted-foreground">
              {/* Chats are kept through an update only where the terminal host keeps their agents. */}
              {isWindowsUserAgent()
                ? t(
                    'auto.components.UpdateCard.b1d867f4fb',
                    "Your terminal sessions won't be interrupted during the update."
                  )
                : t(
                    'auto.components.UpdateCard.2d6c3703a9',
                    "Your terminal sessions and most chats won't be interrupted during the update."
                  )}
            </p>
          </div>
        </Card>
      )}
      <Card
        size="notice"
        role="complementary"
        aria-label={getUpdateCardAriaLabel(status, t)}
        aria-live="polite"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={`relative ${animationClass}`}
      >
        {cardContent}
      </Card>
    </div>
  )
}
