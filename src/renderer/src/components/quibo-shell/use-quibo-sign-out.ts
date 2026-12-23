import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { planOrganisationSignOut } from '../../../../shared/quibo/organisation-entries'
import { signOutOfOrganisation } from './quibo-organisation-settings'
import { withdrawForgottenSecrets } from './quibo-secrets-client'
import { signOutCopy } from './quibo-sign-out-copy'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboSettingsWindowState } from './use-quibo-settings-window'
import type { QuiboShellState } from './use-quibo-shell-state'

type SignOutTarget = {
  org: QuiboOrgSummary
  /** This computer's own name. */
  computer: string
  /** Other computers in view that have it too. */
  elsewhere: readonly string[]
  last: boolean
}

export type QuiboSignOutProblem = {
  text: string
  /** Already signed out, but an app may still have a copy of a secret; `confirm` tries again. */
  stillCopied: boolean
}

export type QuiboSignOutStatus =
  | ({ kind: 'ready' } & SignOutTarget)
  | { kind: 'elsewhere'; computers: readonly string[] }
  | { kind: 'unreadable' }

export type QuiboSignOut = {
  status: QuiboSignOutStatus
  ask: () => void
  /** What the person was asked about; later polls must not change it. */
  asked: SignOutTarget | null
  cancel: () => void
  /** Why it failed, or null once the connection is gone. */
  confirm: () => Promise<QuiboSignOutProblem | null>
}

type ShellReading = Pick<QuiboShellState, 'activeComputer' | 'activeOrg' | 'fleet' | 'health'>

function readStatus(
  { activeComputer, activeOrg, fleet, health }: ShellReading,
  savedSettings: Readonly<Record<string, unknown>> | null,
  nameThisComputer: (hostname: string | undefined) => string
): QuiboSignOutStatus {
  if (!activeOrg) {
    return { kind: 'unreadable' }
  }
  if (!activeComputer.isLocal && !activeComputer.isAllMachines) {
    return { kind: 'elsewhere', computers: [formatComputerName(activeComputer.label)] }
  }
  const local = fleet.find(({ computer }) => computer.isLocal)
  const elsewhere = activeComputer.isAllMachines
    ? fleet
        .filter(
          ({ computer, orgs }) =>
            !computer.isLocal && orgs.some(({ name }) => name === activeOrg.name)
        )
        .map(({ computer }) => formatComputerName(computer.label))
    : []
  // All Machines merges by name, and another computer's entry can have another address.
  const org = activeComputer.isAllMachines
    ? local?.orgs.find(({ name }) => name === activeOrg.name)
    : activeOrg
  if (!org && local?.orgsAnswered && elsewhere.length > 0) {
    return { kind: 'elsewhere', computers: elsewhere }
  }
  const plan =
    org && savedSettings
      ? planOrganisationSignOut(
          { organisations: savedSettings.organisations, engineUrl: savedSettings.engineUrl },
          org
        )
      : null
  if (!org || !plan) {
    return { kind: 'unreadable' }
  }
  const hostname =
    local?.health?.hostname ?? (activeComputer.isLocal ? health?.hostname : undefined)
  return {
    kind: 'ready',
    org,
    computer: nameThisComputer(hostname),
    elsewhere,
    last: plan.left === 0
  }
}

/** Signing out of the selected organisation, always on this computer and never on a paired one. */
export function useQuiboSignOut(
  state: Pick<QuiboShellState, 'refreshAll'> & ShellReading,
  savedSettings: Readonly<Record<string, unknown>> | null,
  settingsWindow: QuiboSettingsWindowState
): QuiboSignOut {
  const t = useTranslate()
  const [asked, setAsked] = useState<SignOutTarget | null>(null)
  const { activeComputer, activeOrg, fleet, health, refreshAll } = state
  const { requestClose } = settingsWindow
  const status = useMemo(
    () =>
      readStatus({ activeComputer, activeOrg, fleet, health }, savedSettings, (hostname) =>
        hostname
          ? t('quibo.shell.orgPages.thisComputer', '{{computer}} (this computer)', {
              computer: formatComputerName(hostname)
            })
          : t('quibo.shell.computers.thisComputer', 'This computer')
      ),
    [activeComputer, activeOrg, fleet, health, savedSettings, t]
  )
  const forgottenRef = useRef(false)
  const finish = useCallback(() => {
    setAsked(null)
    if (forgottenRef.current) {
      forgottenRef.current = false
      requestClose()
      void refreshAll()
    }
  }, [refreshAll, requestClose])
  const confirm = async (): Promise<QuiboSignOutProblem | null> => {
    if (!asked) {
      return null
    }
    if (!forgottenRef.current) {
      const result = await signOutOfOrganisation(asked.org)
      if (!result.ok) {
        const text =
          result.problem === 'refused'
            ? signOutCopy('failed', { reason: result.reason })
            : signOutCopy('missing')
        return { text, stillCopied: false }
      }
      forgottenRef.current = true
    }
    // Only after the list was saved: before that, a poll would hand the copies out again.
    if (!(await withdrawForgottenSecrets())) {
      return { text: signOutCopy('stillCopied'), stillCopied: true }
    }
    toast.success(
      t('quibo.shell.orgPages.signedOut', 'Signed out of {{organisation}} on {{computer}}', {
        organisation: asked.org.name,
        computer: asked.computer
      })
    )
    finish()
    return null
  }
  return {
    status,
    ask: () => {
      if (status.kind === 'ready') {
        setAsked(status)
      }
    },
    asked,
    cancel: finish,
    confirm
  }
}
