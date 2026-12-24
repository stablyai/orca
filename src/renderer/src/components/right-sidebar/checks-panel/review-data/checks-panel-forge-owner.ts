import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { forgeCredentialTarget } from '@/runtime/source-control/forge/forge-credential-target'
import { useAppStore } from '@/store/index'

/** A failed checks/comments read, naming the machine that answered so a sign-in error is actionable. */
export function checksPanelLoadErrorMessage(error: unknown, ownerHostId: string): string {
  const detail = readIpcErrorDetail(error) ?? errorMessage(error)
  let machine: string
  try {
    const target = forgeCredentialTarget({ repoOwnerExecutionHostId: ownerHostId })
    machine =
      target.kind === 'environment'
        ? selectExecutionHostDisplayLabel(
            useAppStore.getState(),
            toRuntimeExecutionHostId(target.environmentId)
          )
        : translate('auto.runtime.forgeCredentialTarget.thisComputer', 'this computer')
  } catch {
    return detail
  }
  return translate(
    'auto.components.right.sidebar.checks.panel.loadFailedOnMachine',
    'Could not load from {{machine}}: {{detail}}',
    { machine, detail }
  )
}
