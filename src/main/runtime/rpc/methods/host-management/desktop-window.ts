import {
  DESKTOP_OPEN_MOBILE_PAIRING_METHOD,
  DesktopOpenMobilePairingParamsSchema
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { defineMethod } from '../../core'
import {
  requestBackgroundWindowOpen,
  requestMobilePairingUiOpen
} from '../../../../window/activation/background-window-open'
import { requestDesktopAppRestart } from '../../../../window/activation/desktop-app-restart'

export const DESKTOP_WINDOW_METHODS = [
  // `orca open` asks the running app instead of relaunching it, which would hand it the foreground.
  defineMethod({
    name: 'desktop.openWindowInBackground',
    permission: 'desktop-control',
    share: 'not-shared',
    params: null,
    handler: async () => ({ requested: requestBackgroundWindowOpen() })
  }),
  // Opens Settings > Mobile on screen; owner desktop only, never mints or returns credentials.
  defineMethod({
    name: DESKTOP_OPEN_MOBILE_PAIRING_METHOD,
    permission: 'desktop-control',
    share: 'not-shared',
    params: DesktopOpenMobilePairingParamsSchema,
    handler: ({ environmentId }, ctx) => {
      if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
        throw new Error('desktop_owner_required')
      }
      return {
        opened: requestMobilePairingUiOpen(environmentId),
        host: environmentId ?? 'local'
      }
    }
  }),
  // `orca open --restart`: the running app relaunches itself, so it keeps its desktop session env.
  defineMethod({
    name: 'desktop.restartApp',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx) => {
      if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
        throw new Error('desktop_owner_required')
      }
      return requestDesktopAppRestart()
    }
  })
]
