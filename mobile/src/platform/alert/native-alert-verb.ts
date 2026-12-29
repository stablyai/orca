import { Alert, Platform } from 'react-native'
import {
  alertParamsSchema,
  type alertResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-alert-verb'
import type * as z from 'zod'

export function serveNativeAlertVerb(params: unknown): Promise<z.infer<typeof alertResultSchema>> {
  const { title, message, buttons } = alertParamsSchema.parse(params)
  return new Promise((resolve) => {
    const dismissed = () => resolve({ pressed: null })
    const ownButtons = buttons?.length
      ? buttons.map((button, pressed) => ({ ...button, onPress: () => resolve({ pressed }) }))
      : undefined
    // Android draws its own OK button for one without a text.
    const android = Platform.OS === 'android' ? [{ onPress: dismissed }] : undefined
    Alert.alert(title, message, ownButtons ?? android, { cancelable: true, onDismiss: dismissed })
    // An alert with no buttons of its own reports nothing on iOS; the page has nothing to wait for.
    if (ownButtons === undefined && android === undefined) {
      dismissed()
    }
  })
}
