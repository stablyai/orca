import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'

/** Asks in Orca's confirmation dialog, unless the setting that guards the question is off. */
export type PerforceAsk = (
  question: string,
  enabled: boolean,
  confirmLabel: string,
  destructive?: boolean
) => Promise<boolean>

export function perforceAsk(confirm: ConfirmationDialogContextValue): PerforceAsk {
  return async (question, enabled, confirmLabel, destructive = false) =>
    !enabled ||
    confirm({
      title: confirmLabel,
      description: question,
      confirmLabel,
      confirmVariant: destructive ? 'destructive' : 'default'
    })
}
