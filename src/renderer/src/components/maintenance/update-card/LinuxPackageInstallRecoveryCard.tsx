import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  LinuxPackageInstallInstructions,
  LinuxPackageInstallRecovery
} from '../../../../../shared/updater/update-status-types'
import { UpdateErrorCardContent } from './UpdateErrorCardContent'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { linuxPackageCommandUnavailableText } from '@/app-shell/updates/updater-message-copy'
import { useMountedRef } from '@/hooks/useMountedRef'

function copiedNote(packageFileName: string): string {
  return translate(
    'auto.components.LinuxPackageInstallRecoveryCard.aa57fa4f80',
    'Command copied. Quit Kairo, run it in a system terminal to install {{value0}}, then reopen Kairo.',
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
  const TITLE = t(
    'auto.components.LinuxPackageInstallRecoveryCard.53e1559f99',
    'Manual Install Required'
  )
  const SUMMARY = t(
    'auto.components.LinuxPackageInstallRecoveryCard.a7ac6ec78b',
    'Kairo downloaded the system package. Quit Kairo before finishing the update from a terminal.'
  )
  const EXPLAINER = t(
    'auto.components.LinuxPackageInstallRecoveryCard.82c6dbea00',
    'Copy the command, quit Kairo, and run it in a system terminal on the computer where Kairo is installed. Reopen Kairo after it finishes.'
  )
  const AGENT_NOTE = t(
    'auto.components.LinuxPackageInstallRecoveryCard.53c4b8e148',
    'No usable authentication agent answered the privileged install request.'
  )
  const TRUST_NOTE = t(
    'auto.components.LinuxPackageInstallRecoveryCard.b7e7c5bc95',
    'Kairo checks the downloaded file against the release metadata at the moment it builds this command. The system package itself is not signature-checked, and Kairo cannot vouch for the file after that point.'
  )
  const CHECKING_LABEL = t(
    'auto.components.LinuxPackageInstallRecoveryCard.c732bcbf8f',
    'Checking package...'
  )
  const [pendingAction, setPendingAction] = useState<'copy' | 'show' | null>(null)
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
          toast.success(copiedNote(instructions.packageFileName))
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

  // Keep the action label stable; toast confirms the copy.
  const copyAction = {
    label: t('auto.components.LinuxPackageInstallRecoveryCard.55c86654b7', 'Copy Install Command'),
    pendingLabel: CHECKING_LABEL,
    isPending: pendingAction === 'copy',
    disabled: pendingAction !== null,
    onClick: handleCopyCommand
  }
  const showAction = {
    label: t('auto.components.LinuxPackageInstallRecoveryCard.e3de29c86a', 'Show Package'),
    pendingLabel: CHECKING_LABEL,
    isPending: pendingAction === 'show',
    disabled: pendingAction !== null,
    onClick: handleShowPackage
  }
  const officialReleaseAction = releaseUrl
    ? {
        label: t('auto.components.UpdateCard.47126bcf57', 'Download Manually'),
        onClick: () => {
          setActionError(null)
          void window.api.shell.openUrl(releaseUrl).catch((error: unknown) => {
            if (isCurrentRecovery()) {
              setActionError(toMessage(error))
            }
          })
        }
      }
    : undefined

  const detail = [
    recovery.reason === 'authentication-agent-unavailable' ? AGENT_NOTE : null,
    recovery.reason === 'manual-install-required' ? null : diagnostic,
    TRUST_NOTE
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <UpdateErrorCardContent
      title={TITLE}
      summary={SUMMARY}
      explainer={commandUnavailable ? undefined : EXPLAINER}
      detail={detail}
      // Reveal becomes primary only when no safe command exists.
      primaryAction={commandUnavailable ? showAction : copyAction}
      secondaryAction={commandUnavailable ? undefined : showAction}
      tertiaryAction={officialReleaseAction}
      footnote={actionError ? { text: actionError, tone: 'destructive' } : undefined}
      onClose={onClose}
    />
  )
}
