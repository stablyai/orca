import { OPENCLAW_AUTOMATION_FAILURE_COPY as EN } from '../../../../../shared/automations/external/external-automation-failure-copy'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { Translate } from '@/i18n/use-translate'

// Cached manager errors and thrown action errors have different Error/IPC wrappers.
export function getExternalAutomationErrorMessage(message: string, t: Translate): string {
  const detail = unwrapIpcErrorMessage(message, t) ?? message
  switch (detail.replace(/^Error: /, '')) {
    case EN.invalidInventory:
      return t('automations.external.errors.invalidInventory', EN.invalidInventory)
    case EN.incompleteInventory:
      return t('automations.external.errors.incompleteInventory', EN.incompleteInventory)
    case EN.localGatewayRequired:
      return t('automations.external.errors.localGatewayRequired', EN.localGatewayRequired)
    default:
      return message
  }
}
