import type React from 'react'
import { QuiboConnectComputerDialog } from './QuiboConnectComputerDialog'
import { QuiboConnectOrganisationDialog } from './QuiboConnectOrganisationDialog'
import type { QuiboAddOrganisation } from './use-quibo-add-organisation'

export function QuiboAddOrganisationDialogs({
  add
}: {
  add: QuiboAddOrganisation
}): React.JSX.Element | null {
  const { flow, closeFlow, factorySettings, restoreFocus } = add
  if (flow?.kind === 'organisation') {
    return (
      <QuiboConnectOrganisationDialog
        settingKeys={flow.settingKeys}
        factorySettings={factorySettings}
        onClose={closeFlow}
        onCloseAutoFocus={restoreFocus}
      />
    )
  }
  return flow ? (
    <QuiboConnectComputerDialog onClose={closeFlow} onCloseAutoFocus={restoreFocus} />
  ) : null
}
