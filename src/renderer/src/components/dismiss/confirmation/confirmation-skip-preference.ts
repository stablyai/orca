import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

/** Saves "Don't ask again" quietly; only a failed save is told. Each has a switch in Settings. */
export function persistConfirmationSkipPreference(updates: Partial<GlobalSettings>): void {
  appStoreActions
    .updateSettingsOrThrow(updates)
    .catch(() =>
      toast.error(
        translate(
          'auto.components.confirmation.skip.preference.0b0cb6e3f9',
          'Could not save the confirmation preference.'
        )
      )
    )
}
