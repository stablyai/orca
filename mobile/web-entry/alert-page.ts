import type { AlertButton } from 'react-native'
import type { BridgeAlertParams } from '../src/mobile-web-shell/bridge/native-capabilities/bridge-alert-verb'

// react-native-web exports an Alert that does nothing. The builder points its import here, so a page's alert is
// the phone's own. A shell without the verb leaves it silent, as it always was.
type AlertPresenter = (params: BridgeAlertParams) => Promise<number | null>

let present: AlertPresenter | null = null

export function publishAlertPresenter(next: AlertPresenter | null): void {
  present = next
}

const Alert = {
  alert(
    title: string,
    message?: string,
    buttons?: AlertButton[],
    options?: { onDismiss?: () => void }
  ): void {
    if (present === null) {
      return
    }
    void present({
      title,
      ...(message === undefined ? {} : { message }),
      ...(buttons === undefined
        ? {}
        : {
            buttons: buttons.map(({ text, style }) => ({
              ...(text && { text }),
              ...(style && { style })
            }))
          })
    }).then(
      (pressed) => {
        if (pressed === null) {
          options?.onDismiss?.()
        } else {
          buttons?.[pressed]?.onPress?.()
        }
      },
      () => undefined
    )
  }
}

export default Alert
