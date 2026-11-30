import { actionToast } from '@/lib/toast/action-toast'
import { translate } from '@/i18n/i18n'

/** Include the path back to confirmation when acknowledging its easy-to-regret disable action. */

export type AutomationDeleteConfirmPreferenceActions = {
  updateSettings: (update: { skipDeleteAutomationConfirm: boolean }) => unknown
  openSettingsPage: () => void
  openSettingsTarget: (target: { pane: 'general'; repoId: null; sectionId: string }) => void
}

export function persistSkipDeleteAutomationConfirm(
  actions: AutomationDeleteConfirmPreferenceActions
): void {
  void actions.updateSettings({ skipDeleteAutomationConfirm: true })
  actionToast.success(
    translate(
      'auto.components.automations.AutomationsPage.690b94da54',
      "We'll skip this confirmation next time."
    ),
    {
      description: translate(
        'auto.components.automations.AutomationsPage.d2a01b0b6f',
        'You can change this in Settings.'
      ),
      action: {
        label: translate('auto.components.automations.AutomationsPage.8a3226f172', 'Open Settings'),
        onClick: () => {
          actions.openSettingsPage()
          actions.openSettingsTarget({
            pane: 'general',
            repoId: null,
            sectionId: 'general-skip-delete-automation-confirm'
          })
        }
      }
    }
  )
}
