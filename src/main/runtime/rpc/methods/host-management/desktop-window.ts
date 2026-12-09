import {
  DESKTOP_OPEN_MOBILE_PAIRING_METHOD,
  DesktopOpenMobilePairingParamsSchema
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { defineMethod } from '../../core'
import {
  requestBackgroundWindowOpen,
  requestMobilePairingUiOpen
} from '../../../../window/activation/background-window-open'

export const DESKTOP_WINDOW_METHODS = [
  // `orca open` asks the running app instead of relaunching it, which would hand it the foreground.
  defineMethod({
    name: 'desktop.openWindowInBackground',
    permission: 'desktop-control',
    share: 'not-shared',
    params: null,
    handler: async () => ({ requested: requestBackgroundWindowOpen() })
  }),
  // Opens Settings > Mobile on screen; never mints or returns any pairing code, token, or QR payload.
  defineMethod({
    name: DESKTOP_OPEN_MOBILE_PAIRING_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: DesktopOpenMobilePairingParamsSchema,
    handler: ({ environmentId }) => ({
      opened: requestMobilePairingUiOpen(environmentId),
      host: environmentId ?? 'local'
    })
  })
]
