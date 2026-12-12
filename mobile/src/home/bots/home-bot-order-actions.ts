import { Alert } from 'react-native'
import type { Translate } from '../../i18n/mobile-i18n'

export function retryHomeBotOrderAction(
  action: () => Promise<boolean>,
  t: Translate
): Promise<boolean> {
  return action().then((saved) => {
    if (!saved) {
      Alert.alert(
        t('home.bots.orderFailed', 'Couldn’t save bot order'),
        t('home.bots.orderFailedRetry', 'Your pins and order weren’t saved. Try again.'),
        [
          { text: t('common.cancel', 'Cancel'), style: 'cancel' },
          {
            text: t('common.retry', 'Retry'),
            onPress: () => void retryHomeBotOrderAction(action, t)
          }
        ]
      )
    }
    return saved
  })
}
