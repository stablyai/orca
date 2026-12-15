import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { translate } from '../../i18n/mobile-i18n'
import { PROMPT_ACTION_CATEGORY, PROMPT_ACTION_ID } from './prompt-action-ids'

/**
 * Allow, Deny and Open on phone. Wear OS mirrors these buttons to a paired watch on its own.
 * There is no "Always allow": a tap on a wrist or a lock screen must never widen permissions.
 * Whether a given prompt can be answered by one tap is decided at tap time, by `optionForDecision`.
 */
export async function ensurePromptActionCategory(): Promise<void> {
  if (Platform.OS !== 'android') {
    return
  }
  await Notifications.setNotificationCategoryAsync(PROMPT_ACTION_CATEGORY, [
    {
      identifier: PROMPT_ACTION_ID.allow,
      buttonTitle: translate('notifications.promptActions.allow', 'Allow'),
      options: { opensAppToForeground: false }
    },
    {
      identifier: PROMPT_ACTION_ID.deny,
      buttonTitle: translate('notifications.promptActions.deny', 'Deny'),
      options: { opensAppToForeground: false }
    },
    {
      identifier: PROMPT_ACTION_ID.open,
      buttonTitle: translate('notifications.promptActions.open', 'Open on phone'),
      options: { opensAppToForeground: true }
    }
  ])
}
