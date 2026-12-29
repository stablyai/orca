import {
  LiveActivityRegistrationParams,
  LiveActivitySessionParams,
  LiveActivityRemovalParams
} from '#shared/notifications/live-activity-contract'
import type { z } from 'zod'
import { createNotificationStreamFilter } from './notification-stream-policy'
import {
  defineStreamingMethod,
  defineMethod,
  InvalidArgumentError,
  type RpcContext
} from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { setThreadNotificationSnooze } from '../../../push/notifications/thread-notification-snoozes'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  NotificationGetMissedSinceParams,
  NotificationPushCoverageParams,
  type PushCoverageResult,
  NotificationRegisterPushParams,
  NotificationReportDesktopPresenceParams,
  NotificationSetThreadSnoozeParams,
  NotificationUnsubscribeParams,
  NotificationsSubscribeParams
} from '../../../../../shared/rpc-contract/notifications/notifications-params'

// Use a per-process counter so same-millisecond subscriptions cannot collide.
let notificationsSubscriptionSeq = 0

type DesktopPresenceReportContext = Pick<RpcContext, 'clientKind' | 'connectionId' | 'signal'> & {
  runtime: Pick<OrcaRuntimeService, 'parts'>
}

/** Only a paired desktop's or browser's own socket speaks for its user; the report lives as long as it. */
export function reportDesktopPresence(
  params: { away: boolean },
  { runtime, clientKind, connectionId, signal }: DesktopPresenceReportContext
): { recorded: boolean } {
  // A closed socket already ran its cleanups, so a late report would never be forgotten.
  if (clientKind !== 'runtime' || !connectionId || signal?.aborted) {
    return { recorded: false }
  }
  runtime.parts.events.mobileNotifications.reportDesktopClientPresence(
    connectionId,
    params.away,
    (forget) =>
      runtime.parts.events.subscriptions.register(
        `desktop-presence-${connectionId}`,
        forget,
        connectionId
      )
  )
  return { recorded: true }
}

type PushCoverageContext = Pick<RpcContext, 'clientKind'> & {
  runtime: Pick<OrcaRuntimeService, 'parts'>
}

/** A mirroring desktop skips the phones this host already pushed; a phone of its own still gets the alert. */
export async function pushCoverage(
  params: z.infer<typeof NotificationPushCoverageParams>,
  { runtime, clientKind }: PushCoverageContext
): Promise<PushCoverageResult> {
  return clientKind === 'runtime'
    ? runtime.parts.events.mobileNotifications.coveredPushTokenDigests(params)
    : { coveredTokenDigests: [] }
}

// Legacy callers retain filtered socket alerts; push clients opt into the full event stream.
export const NOTIFICATION_METHODS = [
  defineMethod({
    name: 'notifications.resolveLiveActivitySession',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: LiveActivitySessionParams,
    handler: async (params, { runtime, clientKind, pairedDeviceId }) => ({
      target:
        clientKind === 'mobile' && pairedDeviceId
          ? runtime.parts.events.mobileNotifications.resolveLiveActivitySession(
              pairedDeviceId,
              params.activityId,
              params.sessionId
            )
          : null
    })
  }),
  defineMethod({
    name: 'notifications.registerLiveActivity',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: LiveActivityRegistrationParams,
    handler: async (params, { runtime, clientKind, pairedDeviceId }) => {
      if (clientKind !== 'mobile' || !pairedDeviceId) {
        return { registered: false }
      }
      return (
        (await runtime.parts.events.mobileNotifications.registerLiveActivity(
          pairedDeviceId,
          params
        )) ?? { registered: false }
      )
    }
  }),
  defineMethod({
    name: 'notifications.unregisterLiveActivity',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: LiveActivityRemovalParams,
    handler: async (params, { runtime, clientKind, pairedDeviceId }) => {
      if (clientKind !== 'mobile' || !pairedDeviceId) {
        return { unregistered: false }
      }
      runtime.parts.events.mobileNotifications.unregisterLiveActivity(
        pairedDeviceId,
        params.activityId
      )
      return { unregistered: true }
    }
  }),
  defineStreamingMethod({
    name: 'notifications.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: NotificationsSubscribeParams,
    handler: async (params, { runtime, connectionId }, emit) => {
      const shouldEmit = createNotificationStreamFilter(params?.includeDesktopSuppressed)
      await new Promise<void>((resolve) => {
        const unsubscribe = runtime.parts.events.mobileNotifications.onDispatched((event) => {
          if (shouldEmit(event)) {
            emit(event)
          }
        })

        // Key cleanup by socket plus sequence so concurrent subscriptions cannot evict each other.
        const seq = ++notificationsSubscriptionSeq
        const subscriptionId = `notifications-${connectionId ?? 'inproc'}-${seq}`
        runtime.parts.events.subscriptions.register(
          subscriptionId,
          () => {
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )

        // Send epoch before the reconnect watermark so getMissedSince knows the counter lifetime (#8591).
        emit({
          type: 'ready',
          subscriptionId,
          epoch: runtime.parts.events.mobileNotifications.getEpoch()
        })
      })
    }
  }),
  defineMethod({
    name: 'notifications.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: NotificationUnsubscribeParams,
    handler: async (params, { runtime }) => {
      runtime.parts.events.subscriptions.cleanup(params.subscriptionId)
      return { unsubscribed: true }
    }
  }),
  defineMethod({
    name: 'notifications.getMissedSince',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: NotificationGetMissedSinceParams,
    // Runtime sequence/epoch is authoritative for notifications missed while the socket was reaped.
    handler: async (params, { runtime }) => {
      const missed = runtime.parts.events.mobileNotifications.getMissedSince(
        params.lastSeenSeq,
        params.epoch
      )
      return {
        notifications: missed.filter(
          createNotificationStreamFilter(params.includeDesktopSuppressed)
        ),
        epoch: runtime.parts.events.mobileNotifications.getEpoch(),
        ...(params.deliveredPushes
          ? {
              dismissedPushes: runtime.parts.events.mobileNotifications.reconcileDismissedPushes(
                params.deliveredPushes
              )
            }
          : {})
      }
    }
  }),
  defineMethod({
    name: 'notifications.setThreadSnooze',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: NotificationSetThreadSnoozeParams,
    handler: (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can snooze thread notifications.')
      }
      return setThreadNotificationSnooze(context.runtime.parts.host.requireStore(), params)
    }
  }),
  defineMethod({
    name: 'notifications.reportDesktopPresence',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: NotificationReportDesktopPresenceParams,
    handler: async (params, context) => reportDesktopPresence(params, context)
  }),
  defineMethod({
    name: 'notifications.pushCoverage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: NotificationPushCoverageParams,
    handler: async (params, context) => pushCoverage(params, context)
  }),
  defineMethod({
    name: 'notifications.registerPush',
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: NotificationRegisterPushParams,
    // Register only the transport-proven revocable mobile device; CLI/in-process callers have no device identity.
    handler: async (params, { runtime, clientKind, pairedDeviceId }) => {
      if (clientKind !== 'mobile' || !pairedDeviceId) {
        return { registered: false, reason: 'not_mobile' }
      }
      // The paired identity is spread last so no parameter can ever override it.
      return await runtime.parts.events.mobileNotifications.registerPushDevice({
        ...params,
        deviceId: pairedDeviceId
      })
    }
  }),
  defineMethod({
    name: 'notifications.testPush',
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime, clientKind, pairedDeviceId }) => {
      if (clientKind !== 'mobile' || !pairedDeviceId) {
        return { accepted: false, reason: 'not_registered' }
      }
      return await runtime.parts.events.mobileNotifications.testPushDevice(pairedDeviceId)
    }
  }),
  defineMethod({
    name: 'notifications.unregisterPush',
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    // Durable gateway deletion lets unregister succeed even while the gateway is offline.
    handler: async (_params, { runtime, clientKind, pairedDeviceId }) => {
      if (clientKind !== 'mobile' || !pairedDeviceId) {
        return { unregistered: false }
      }
      return await runtime.parts.events.mobileNotifications.unregisterPushDevice(pairedDeviceId)
    }
  })
]
