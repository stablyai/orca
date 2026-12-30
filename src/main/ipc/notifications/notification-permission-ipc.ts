import { Notification, ipcMain, screen } from 'electron'
import { isAgentPopupDisplayId, type AgentPopupDisplay } from '#shared/notifications/agent-popup'
import { POPUP_DISPLAYS_CHANGED_CHANNEL } from '#shared/notifications/notification-channels'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { isFullTrustUIRendererMainFrame } from '../ui'
import type { Store } from '../../persistence/loading-store/store'
import type {
  NotificationDeliveryProbeResult,
  NotificationPermissionStatusResult
} from '../../../shared/notifications/notification-settings-types'
import { readNotificationAuthorizationStatus } from './notification-authorization-status'
import { openNotificationSystemSettings } from './notification-system-settings-link'
import {
  getLastObservedDeliveryOutcome,
  hasTriggeredPermissionDialogThisSession,
  probeNotificationDelivery,
  recordNotificationDeliveryOutcome,
  resetNotificationPermissionEvidence
} from './notification-permission-probe'

type NotificationPermissionIpc = Pick<typeof ipcMain, 'handle'>

let watchingDisplays = false

function notifyDisplaysChanged(): void {
  sendToAllFullWindows(POPUP_DISPLAYS_CHANGED_CHANNEL)
}

export function registerNotificationPermissionHandlers(
  store: Pick<Store, 'getUI' | 'updateUI'>,
  ipc: NotificationPermissionIpc = ipcMain
): void {
  resetNotificationPermissionEvidence()

  ipc.handle('notifications:listPopupDisplays', (event): AgentPopupDisplay[] => {
    if (process.platform !== 'win32' || !isFullTrustUIRendererMainFrame(event)) {
      return []
    }

    // 화면 정보는 설정 창에서 요청할 때만 읽고 변경 알림에는 담지 않는다.
    if (!watchingDisplays) {
      screen.on('display-added', notifyDisplaysChanged)
      screen.on('display-removed', notifyDisplaysChanged)
      screen.on('display-metrics-changed', notifyDisplaysChanged)
      watchingDisplays = true
    }
    const primaryId = screen.getPrimaryDisplay().id
    return screen
      .getAllDisplays()
      .filter(({ id }) => isAgentPopupDisplayId(id))
      .map(({ id, label }) => ({ id, label, primary: id === primaryId }))
  })

  ipc.handle('notifications:openSystemSettings', (): void => {
    openNotificationSystemSettings()
  })

  // Keep the legacy status surface observational; native authorization is read by onboarding below.
  ipc.handle('notifications:getPermissionStatus', (): NotificationPermissionStatusResult => ({
    supported: Notification.isSupported(),
    platform: process.platform,
    requested: store.getUI().notificationPermissionRequested === true
  }))

  ipc.handle(
    'notifications:probeDelivery',
    async (_event, args?: { force?: boolean }): Promise<NotificationDeliveryProbeResult> => {
      // First-use permission onboarding is macOS-only.
      if (process.platform !== 'darwin' || !Notification.isSupported()) {
        return { state: 'unsupported', authoritative: false }
      }
      // Record prompting intent so startup registration cannot trigger a second prompt.
      if (store.getUI().notificationPermissionRequested !== true) {
        store.updateUI({ notificationPermissionRequested: true })
      }
      // Prefer silent native reads so System Settings changes are visible without probe banners.
      const authorization = await readNotificationAuthorizationStatus()
      if (authorization === 'authorized') {
        recordNotificationDeliveryOutcome('delivered')
        return { state: 'delivered', authoritative: true }
      }
      if (authorization === 'denied') {
        recordNotificationDeliveryOutcome('failed')
        return { state: 'blocked', authoritative: true }
      }
      if (authorization === 'not-determined') {
        // Trigger the first-use presenter once, then report awaiting-decision.
        if (!hasTriggeredPermissionDialogThisSession()) {
          void probeNotificationDelivery()
        }
        return { state: 'awaiting-decision', authoritative: true }
      }
      // Without native evidence, cache scheduling probes within the session to avoid repeat banners.
      const lastObservedDeliveryOutcome = getLastObservedDeliveryOutcome()
      if (!args?.force && lastObservedDeliveryOutcome !== null) {
        return {
          state: lastObservedDeliveryOutcome === 'delivered' ? 'delivered' : 'blocked',
          authoritative: false
        }
      }
      return probeNotificationDelivery()
    }
  )
}
