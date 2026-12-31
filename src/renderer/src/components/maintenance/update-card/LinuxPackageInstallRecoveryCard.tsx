import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, ExternalLink, Minus } from 'lucide-react'
import type {
  LinuxPackageInstallInstructions,
  LinuxPackageInstallRecovery
} from '../../../../../shared/updater/update-status-types'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { linuxPackageCommandUnavailableText } from '@/app-shell/updates/updater-message-copy'
import { useMountedRef } from '@/hooks/useMountedRef'

function copiedNote(packageFileName: string): string {
  return translate(
    'auto.components.LinuxPackageInstallRecoveryCard.aa57fa4f80',
    'Command copied. Quit Orca, run it in a system terminal to install {{value0}}, then reopen Orca.',
    {
      value0: packageFileName
    }
  )
}

function toMessage(error: unknown): string {
  const message = String((error as Error)?.message ?? error)
  // Electron prefixes rejected invoke() results with the channel; keep only the user-safe tail.
  return message.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '')
}

export function LinuxPackageInstallRecoveryCard({
  recovery,
  diagnostic,
  releaseUrl,
  onClose
}: {
  recovery: LinuxPackageInstallRecovery
  diagnostic: string
  releaseUrl?: string
  onClose: () => void
}) {
  const t = useTranslate()
  // Translate on render so persisted-language hydration cannot leave the card frozen in English.
  const AGENT_NOTE = t(
    'auto.components.LinuxPackageInstallRecoveryCard.53c4b8e148',
    'No usable authentication agent answered the privileged install request.'
  )
  const TRUST_NOTE = t(
    'auto.components.LinuxPackageInstallRecoveryCard.b7e7c5bc95',
    'Orca checks the downloaded file against the release metadata at the moment it builds this command. The system package itself is not signature-checked, and Orca cannot vouch for the file after that point.'
  )
  const CHECKING_LABEL = t(
    'auto.components.LinuxPackageInstallRecoveryCard.checking',
    'Checking...'
  )
  const SHOW_PACKAGE_LABEL = t(
    'auto.components.LinuxPackageInstallRecoveryCard.showPackage',
    'Show package'
  )
  const COPY_COMMAND_LABEL = t(
    'auto.components.LinuxPackageInstallRecoveryCard.copyCommand',
    'Copy command'
  )
  const [showDetails, setShowDetails] = useState(false)
  const detailId = useId()
  const [pendingAction, setPendingAction] = useState<'copy' | 'show' | null>(null)
  const [copied, setCopied] = useState<{
    recovery: LinuxPackageInstallRecovery
    file: string
  } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  // No trusted sudo/package manager means no safe install command.
  const [commandUnavailable, setCommandUnavailable] = useState(false)
  const mountedRef = useMountedRef()
  const recoveryRef = useRef(recovery)
  useLayoutEffect(() => {
    recoveryRef.current = recovery
  }, [recovery])
  const isCurrentRecovery = (): boolean => mountedRef.current && recoveryRef.current === recovery

  const handleCopyCommand = (): void => {
    if (pendingAction) {
      return
    }
    setCopied(null)
    setPendingAction('copy')
    setActionError(null)
    void (async () => {
      let instructions: LinuxPackageInstallInstructions
      try {
        instructions = await window.api.updater.getLinuxPackageInstallInstructions()
      } catch (error) {
        // Only main can declare no package manager; stale status/sender/artifact failures must retain Copy.
        if (isCurrentRecovery()) {
          setActionError(toMessage(error))
        }
        return
      }
      if (!instructions.ok) {
        if (isCurrentRecovery()) {
          setCommandUnavailable(true)
          setActionError(linuxPackageCommandUnavailableText(instructions))
        }
        return
      }
      if (!isCurrentRecovery()) {
        return
      }
      try {
        await window.api.ui.writeClipboardText(instructions.command)
        if (isCurrentRecovery()) {
          setCopied({ recovery, file: instructions.packageFileName })
        }
      } catch (error) {
        // Clipboard failure does not invalidate the command or remove Copy.
        if (isCurrentRecovery()) {
          setActionError(toMessage(error))
        }
      }
    })().finally(() => {
      if (mountedRef.current) {
        setPendingAction(null)
      }
    })
  }

  const handleShowPackage = (): void => {
    if (pendingAction) {
      return
    }
    setPendingAction('show')
    setActionError(null)
    void window.api.updater
      .showLinuxPackage()
      .catch((error: unknown) => {
        if (isCurrentRecovery()) {
          setActionError(toMessage(error))
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setPendingAction(null)
        }
      })
  }

  const openRelease = (): void => {
    if (!releaseUrl) {
      return
    }
    setActionError(null)
    void window.api.shell.openUrl(releaseUrl).catch((error: unknown) => {
      if (isCurrentRecovery()) {
        setActionError(toMessage(error))
      }
    })
  }

  const detail = [
    recovery.reason === 'authentication-agent-unavailable' ? AGENT_NOTE : null,
    recovery.reason === 'manual-install-required' ? null : diagnostic,
    TRUST_NOTE
  ]
    .filter(Boolean)
    .join(' ')

  const primaryPending = pendingAction === (commandUnavailable ? 'show' : 'copy')
  const primaryLabel = commandUnavailable ? SHOW_PACKAGE_LABEL : COPY_COMMAND_LABEL

  return (
    <div className="flex flex-col p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-sm font-semibold">
          {t('auto.components.LinuxPackageInstallRecoveryCard.title', 'Install update manually')}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 min-w-[44px] min-h-[44px] -m-2"
          onClick={onClose}
          aria-label={t('auto.components.UpdateCard.8acbdd3961', 'Minimize to status bar')}
        >
          <Minus className="size-3.5" />
        </Button>
      </div>
      <p
        role="status"
        className="mt-2.5 text-xs leading-relaxed wrap-anywhere text-muted-foreground"
      >
        {copied?.recovery === recovery
          ? copiedNote(copied.file)
          : commandUnavailable
            ? t(
                'auto.components.LinuxPackageInstallRecoveryCard.bodyCommandUnavailable',
                'Quit Orca, then install the package.'
              )
            : t(
                'auto.components.LinuxPackageInstallRecoveryCard.body',
                'Quit Orca, then run it in a terminal.'
              )}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Button
          variant="default"
          size="toolbar"
          className="aria-disabled:cursor-default"
          // Pending buttons keep focus during long package hashing; handler guards replace native disabled.
          aria-disabled={pendingAction !== null}
          // Reveal becomes primary only when no safe command exists.
          onClick={commandUnavailable ? handleShowPackage : handleCopyCommand}
        >
          <StackedBusyLabel idle={primaryLabel} busy={CHECKING_LABEL} isBusy={primaryPending} />
        </Button>
        {!commandUnavailable ? (
          <Button
            variant="outline"
            size="toolbar"
            className="aria-disabled:cursor-default"
            aria-disabled={pendingAction !== null}
            onClick={handleShowPackage}
          >
            <StackedBusyLabel
              idle={SHOW_PACKAGE_LABEL}
              busy={CHECKING_LABEL}
              isBusy={pendingAction === 'show'}
            />
          </Button>
        ) : releaseUrl ? (
          <Button variant="outline" size="toolbar" onClick={openRelease}>
            {t('auto.components.LinuxPackageInstallRecoveryCard.download', 'Download')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="link-muted"
          size="inlineText"
          className="ml-auto min-h-[28px]"
          onClick={() => setShowDetails((prev) => !prev)}
          aria-expanded={showDetails}
          aria-controls={detailId}
        >
          {t('auto.components.UpdateCard.3553a8672f', 'Details')}
          <ChevronRight
            className={`size-3 transition-transform motion-reduce:transition-none ${showDetails ? 'rotate-90' : ''}`}
          />
        </Button>
      </div>
      <Collapse open={Boolean(actionError)}>
        <p className="pt-2.5 text-xs leading-relaxed text-destructive">{actionError}</p>
      </Collapse>
      <Collapse open={showDetails} id={detailId}>
        <div className="pt-2.5">
          <div className="flex flex-col gap-2 rounded-md bg-muted/40 px-3 py-2">
            <p className="scrollbar-sleek max-h-44 overflow-y-auto break-words font-mono text-[11px] leading-relaxed text-muted-foreground">
              {detail}
            </p>
            {!commandUnavailable && releaseUrl ? (
              <Button
                type="button"
                variant="link-muted"
                size="inlineText"
                className="self-start"
                onClick={openRelease}
              >
                {t(
                  'auto.components.LinuxPackageInstallRecoveryCard.downloadManually',
                  'Download manually'
                )}
                <ExternalLink />
              </Button>
            ) : null}
          </div>
        </div>
      </Collapse>
    </div>
  )
}

function StackedBusyLabel({
  idle,
  busy,
  isBusy
}: {
  idle: string
  busy: string
  isBusy: boolean
}): React.JSX.Element {
  return (
    <span className="inline-grid items-center justify-items-center">
      <span
        aria-hidden={isBusy || undefined}
        className={isBusy ? 'invisible col-start-1 row-start-1' : 'col-start-1 row-start-1'}
      >
        {idle}
      </span>
      <span
        aria-hidden={!isBusy || undefined}
        className={isBusy ? 'col-start-1 row-start-1' : 'invisible col-start-1 row-start-1'}
      >
        {busy}
      </span>
    </span>
  )
}
