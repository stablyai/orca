import { OrcaLiveAlerts } from '../../modules/orca-live-alerts/src'
import { translate } from '../i18n/mobile-i18n'
import type { LiveAlertsNativeAdapter } from './live-alert-types'

function createAdapter(): LiveAlertsNativeAdapter | null {
  const native = OrcaLiveAlerts
  if (!native) {
    return null
  }
  // The channel name and description show in Android settings, so they follow the UI language.
  const channelName = () => translate('liveAlerts.channel.name', 'Live agent activity')
  const channelDescription = () =>
    translate(
      'liveAlerts.channel.description',
      'Ongoing status while coding agents run on your desktop'
    )
  return {
    capabilities: () => {
      try {
        return native.getCapabilities()
      } catch {
        return null
      }
    },
    show: (payload) => native.show(JSON.stringify(payload), channelName(), channelDescription()),
    finish: (payload) => native.finish(payload ? JSON.stringify(payload) : null),
    cancel: () => native.cancel(),
    // The service ends a session whose controller stopped driving it; the tick is proof of life.
    heartbeat: () => native.heartbeat(),
    subscribeTick: (listener) => {
      const subscription = native.addListener('onTick', listener)
      return () => subscription.remove()
    },
    subscribeDismissed: (listener) => {
      const subscription = native.addListener('onDismissed', listener)
      return () => subscription.remove()
    },
    isShowing: () => {
      try {
        return native.isShowing()
      } catch {
        // An older binary without the call: assume the card is ours and keep the cache.
        return true
      }
    },
    subscribeExpired: (listener) => {
      const subscription = native.addListener('onExpired', listener)
      return () => subscription.remove()
    },
    subscribeTaps: (listener) => {
      const deliver = (target: string | null) => {
        if (!target) {
          return
        }
        try {
          listener(JSON.parse(target))
        } catch {
          // A malformed target opens nothing; the tap still brought the app forward.
        }
      }
      const subscription = native.addListener('onOpenTarget', (event) => deliver(event.target))
      deliver(native.consumeLaunchTarget())
      return () => subscription.remove()
    },
    openPromotionSettings: () => native.openPromotionSettings(),
    openAppNotificationSettings: () => native.openAppNotificationSettings(),
    openAppDetailsSettings: () => native.openAppDetailsSettings()
  }
}

export const liveAlertsNative: LiveAlertsNativeAdapter | null = createAdapter()
