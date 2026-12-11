import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'

export type AutomaticAccountSwitchingCardAction =
  EventProps<'automatic_account_switching_card'>['action']

export function trackAutomaticAccountSwitchingCard(
  action: AutomaticAccountSwitchingCardAction
): void {
  track('automatic_account_switching_card', { action })
}

/** Turns on the same setting as Settings › Accounts; false when the save failed and was reported. */
export async function enableAutomaticAccountSwitchingFromCard(): Promise<boolean> {
  try {
    await useAppStore.getState().updateSettingsOrThrow({ automaticAccountSwitching: true })
    return true
  } catch (error) {
    toast.error(
      translate(
        'accounts.automaticSwitch.saveFailed',
        'Could not save automatic account switching'
      ),
      { description: errorMessage(error) }
    )
    return false
  }
}

export function openAutomaticAccountSwitchingSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  // The card changed this computer's setting, so land on this computer's Accounts pane.
  openSettingsTarget({
    pane: 'accounts',
    repoId: null,
    sectionId: 'accounts-automatic-switch',
    hostScope: { kind: 'local' }
  })
  openSettingsPage()
}
