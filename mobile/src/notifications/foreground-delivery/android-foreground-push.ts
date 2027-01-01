import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { getHostListLoadRevision } from '../../host-catalog/host-list-load-sharing'
import { canPresentForegroundPush } from './push-receive'
import { readOrcaPushPayload } from '../payload-identity/push-payload'

export async function presentForegroundPush(
  identifier: string,
  content: Pick<Notifications.NotificationContent, 'title' | 'body' | 'data' | 'sound'> &
    Partial<Pick<Notifications.NotificationContent, 'categoryIdentifier'>>,
  prepare: () => boolean | Promise<boolean | 'only-host'> = () => true,
  check: () => boolean | 'retry' = () => true
): Promise<void> {
  const payload = readOrcaPushPayload(content.data)
  if (!payload) {
    return
  }
  let recheckedHosts = false
  let eligible: boolean | 'retry'
  do {
    const route = await prepare()
    const onlyHost = route === 'only-host'
    const hostRevision = onlyHost ? getHostListLoadRevision() : null
    if (!route || !(await canPresentForegroundPush(payload, onlyHost))) {
      return
    }
    // A token change during the eligibility reads can start another registration.
    eligible = check()
    // Both pairing and routine writes such as lastConnected invalidate the catalog.
    if (eligible === true && onlyHost && hostRevision !== getHostListLoadRevision()) {
      if (recheckedHosts) {
        return
      }
      recheckedHosts = true
      eligible = 'retry'
    }
  } while (eligible === 'retry')
  if (!eligible) {
    return
  }
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: content.title,
      body: content.body,
      data: content.data,
      categoryIdentifier: content.categoryIdentifier ?? undefined,
      sound: content.sound === 'default' ? 'default' : false
    },
    trigger:
      typeof content.data?.channelId === 'string' ? { channelId: content.data.channelId } : null
  })
}

export function startAndroidForegroundPushPresentation(): () => void {
  if (Platform.OS !== 'android') {
    return () => {}
  }

  const subscription = Notifications.addNotificationReceivedListener((notification) => {
    const { trigger, content, identifier } = notification.request
    // Expo emits foreground data pushes but only auto-presents them in the background.
    if (
      !trigger ||
      !('type' in trigger) ||
      trigger.type !== 'push' ||
      trigger.remoteMessage?.notification !== null
    ) {
      return
    }
    const payload = readOrcaPushPayload(content.data)
    if (!payload || payload.kind === 'dismiss' || (!content.title && !content.body)) {
      return
    }

    void presentForegroundPush(identifier, content).catch((error: unknown) => {
      console.warn('[push] Foreground notification presentation failed', error)
    })
  })
  return () => subscription.remove()
}
