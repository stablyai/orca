import { Alert } from 'react-native'
import {
  alertParamsSchema,
  type alertResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-alert-verb'
import type * as z from 'zod'

export function serveNativeAlertVerb(params: unknown): Promise<z.infer<typeof alertResultSchema>> {
  const { title, message, buttons } = alertParamsSchema.parse(params)
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      buttons?.map((button, pressed) => ({ ...button, onPress: () => resolve({ pressed }) })),
      { cancelable: true, onDismiss: () => resolve({ pressed: null }) }
    )
    // An alert with no buttons of its own reports nothing on iOS; the page has nothing to wait for.
    if (buttons === undefined || buttons.length === 0) {
      resolve({ pressed: null })
    }
  })
}
