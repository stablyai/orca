import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { copyConnectorDiagnostics } from './bot-connector-diagnostics-copy'
import { botErrorMessage } from '../core/bot-presentation'

export async function runCardAction(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } catch (error: unknown) {
    toast.error(botErrorMessage(error))
  } finally {
    setBusy(false)
  }
}

export function connectorDiagnosticsAction(
  t: Translate,
  setBusy: (busy: boolean) => void,
  request: Parameters<typeof copyConnectorDiagnostics>[0]
) {
  return {
    label: t('bots.telegram.card.exportDiagnostics', 'Export diagnostics'),
    onClick: () =>
      void runCardAction(setBusy, async () => {
        await copyConnectorDiagnostics(request, {
          exportFailed: t('bots.telegram.card.diagnosticsFailed', 'Could not export diagnostics.'),
          copied: t('bots.telegram.card.diagnosticsCopied', 'Diagnostics copied to clipboard'),
          copyFailed: t(
            'bots.telegram.card.diagnosticsCopyFailed',
            'Could not copy diagnostics to clipboard'
          )
        })
      })
  }
}
