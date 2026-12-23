import type React from 'react'
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isHomeFolderRepo } from './quibo-org-apps'
import { QuiboConnectComputerDialog } from './QuiboConnectComputerDialog'
import { QuiboOnboardingWizard } from './QuiboOnboardingWizard'
import type { QuiboSettingsWindowState } from './use-quibo-settings-window'

type WizardProps = React.ComponentProps<typeof QuiboOnboardingWizard>

export function QuiboAddOrganisationDialogs({
  hostRepos,
  settings: { open: settingsOpen, openSettings },
  ...wizard
}: Omit<WizardProps, 'repos' | 'onOpenAccounts'> & {
  /** Every repository of the selected computer. */
  hostRepos: readonly Repo[]
  settings: QuiboSettingsWindowState
}): React.JSX.Element | null {
  const { flow, closeFlow, restoreFocus } = wizard.add
  const orcaWelcomeVisible = useAppStoreKey('contextualToursOnboardingVisible')
  const repos = useMemo(
    () => hostRepos.filter(({ displayName }) => !isHomeFolderRepo(displayName)),
    [hostRepos]
  )
  if (flow === 'organisation') {
    // Settings opened from a step cover the setup; closing them brings it back.
    return orcaWelcomeVisible || settingsOpen ? null : (
      <QuiboOnboardingWizard
        {...wizard}
        repos={repos}
        onOpenAccounts={() => openSettings('accounts')}
      />
    )
  }
  return flow ? (
    <QuiboConnectComputerDialog onClose={closeFlow} onCloseAutoFocus={restoreFocus} />
  ) : null
}
