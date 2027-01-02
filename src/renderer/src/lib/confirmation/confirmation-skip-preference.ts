import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'

/** Where Settings turns each question back on. */
const SWITCHES = {
  skipCloseMultipleTabsConfirm: {
    pane: 'general',
    sectionId: 'general-skip-close-multiple-tabs-confirm'
  },
  skipDeleteThreadConfirm: { pane: 'general', sectionId: 'general-skip-delete-thread-confirm' },
  skipDeleteChatConfirm: { pane: 'general', sectionId: 'general-skip-delete-chat-confirm' },
  skipDeleteArtifactConfirm: { pane: 'general', sectionId: 'general-skip-delete-artifact-confirm' },
  skipDeleteAutomationConfirm: {
    pane: 'general',
    sectionId: 'general-skip-delete-automation-confirm'
  },
  skipRemovePhoneConfirm: { pane: 'general', sectionId: 'general-skip-remove-phone-confirm' },
  skipBotAgentSwitchConfirm: { pane: 'bots' },
  skipRemoveAccessConfirm: { pane: 'bots' }
} as const

/** Saves "Don't ask again" and says where to undo it, or that it could not be saved. */
export function persistConfirmationSkipPreference(setting: keyof typeof SWITCHES): void {
  const { updateSettingsOrThrow, openSettingsPage, openSettingsTarget } = appStoreActions
  updateSettingsOrThrow({ [setting]: true }).then(
    () =>
      toast.success(
        translate(
          'auto.components.confirmation.skip.saved',
          "We'll skip this confirmation next time."
        ),
        {
          description: translate(
            'auto.components.confirmation.skip.savedDescription',
            'You can change this in Settings.'
          ),
          duration: 8000,
          action: {
            label: translate('auto.components.confirmation.skip.openSettings', 'Open Settings'),
            onClick: () => {
              // First, because a second window hands its target to the main one when Settings opens.
              openSettingsTarget({ ...SWITCHES[setting], repoId: null })
              openSettingsPage()
            }
          }
        }
      ),
    () =>
      toast.error(
        translate(
          'auto.components.confirmation.skip.preference.0b0cb6e3f9',
          'Could not save the confirmation preference.'
        )
      )
  )
}
