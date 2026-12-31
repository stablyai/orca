import { createHash } from 'node:crypto'
import {
  NotificationAttentionReadFrontiers,
  notificationWasAcknowledged
} from '../../../../shared/notifications/notification-attention-acknowledgement'
import {
  getEffectiveNotificationSoundId,
  type NotificationAttentionAcknowledgement,
  type NotificationSettings
} from '../../../../shared/notifications/notification-settings-types'
import {
  reserveNotificationCooldown,
  reservePhoneAlertCooldown
} from '#shared/notifications/notification-burst-cooldown'
import {
  structuredPromptNoLongerPending,
  structuredPromptWasSettled,
  type StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import type {
  MobilePushTestResult,
  MobilePushRegisterInput,
  MobilePushRegisterResult
} from '../../../../shared/notifications/mobile-push-contract'
import {
  MobileNotificationReplayBuffer,
  recordMobileNotificationDelivery
} from './mobile-notification-replay'
import type * as Rpc from '../../../../shared/rpc-contract/notifications/notifications-params'
import { notifyRuntimeListeners as notify } from '../../events/runtime-listener-delivery'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'
import { DesktopClientPresenceTracker } from './desktop-client-presence-tracker'
import type { DeliveredNotificationIdentity } from '../../../../shared/notifications/mobile-notification-identity'
import type {
  MobileNotificationDispatchEvent,
  MobileNotificationEvent
} from '#shared/notifications/mobile-notification-events'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { unscopeSharedFolderWorkspaceKey } from '../../../../shared/workspace/identity/shared-folder-workspace-id'
import { StructuredQuestionRecovery as Recovery } from './structured-question-recovery'

// Stable across restarts, safe for APNs collapse IDs, and no plugin-supplied key in push metadata.
function pluginNotificationId(pluginId: string, key: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([pluginId, key]))
    .digest('base64url')
  return `plugin:${digest}`
}

/** The Machines switch covers this desktop's banners only; phones still get the notice. */
function mutesThisComputer(settings: NotificationSettings | undefined): boolean {
  return settings?.mutedNotificationSourceIds.includes(LOCAL_EXECUTION_HOST_ID) === true
}

/** The desktop push service, once it exists; absent on hosts that never started one. */
export type MobilePushRegistrar = {
  test(deviceId: string): Promise<MobilePushTestResult>
  register(input: MobilePushRegisterInput): Promise<MobilePushRegisterResult>
  unregister(deviceId: string): Promise<{ unregistered: boolean }>
  coveredTokenDigests(request: Rpc.PushCoverageRequest): Promise<Rpc.PushCoverageResult>
}

/** Host news for its owner with no agent turn behind it; `id` keys its cooldown and its phone notice. */
export type OwnerNotice = {
  id: string
  title: string
  body: string
  /** Where a tap on a phone or a click on the desktop banner opens; with `botId`, that bot's item or home. */
  worktreeId?: string
  paneKey?: string
  botId?: string
  /** False when the phone already hears it another way, like a failed turn's own push. */
  phone?: false
  /** False when this host's windows already show it, like an access request's toast. */
  desktop?: false
}

export class RuntimeMobileNotificationController {
  private readonly ownerNoticeCooldown = new Map<string, number>()
  private readonly attentionReads = new NotificationAttentionReadFrontiers()
  private readonly listeners = new Set<(event: MobileNotificationEvent) => void>()
  private readonly legacyCooldown = new Map<string, number>()
  private presence?: AbortController
  private readonly replay = new MobileNotificationReplayBuffer()
  private pushRegistrar: MobilePushRegistrar | null = null
  private dismissalStore: MobileNotificationDismissalStore | null = null
  private readonly desktopClients = new DesktopClientPresenceTracker()

  private readonly pending = new Recovery(() => this.dismissalStore, this.retireDelivery.bind(this))

  configureDismissalStore(userDataPath: string): void {
    this.dismissalStore = new MobileNotificationDismissalStore(userDataPath, this.pending.recover)
    this.pending.recover()
  }

  recoverStructuredQuestions = this.pending.attach.bind(this.pending)

  /** Waits for the pending dismissal write without closing the store. */
  async flushDismissals(): Promise<void> {
    await this.dismissalStore?.flush()
    await this.pending.drain()
    await this.dismissalStore?.flush()
  }

  closeDismissals(): Promise<void> {
    this.presence?.abort()
    this.presence = undefined
    this.pending.close()
    return this.dismissalStore?.close() ?? Promise.resolve()
  }

  reconcileDismissedPushes(
    delivered: readonly DeliveredNotificationIdentity[]
  ): DeliveredNotificationIdentity[] {
    return this.dismissalStore?.reconcile(delivered) ?? []
  }

  setPushRegistrar(registrar: MobilePushRegistrar | null): void {
    this.pushRegistrar = registrar
  }

  async registerPushDevice(input: MobilePushRegisterInput): Promise<MobilePushRegisterResult> {
    return (
      (await this.pushRegistrar?.register(input)) ?? {
        registered: false,
        reason: 'gateway_unreachable'
      }
    )
  }

  async testPushDevice(deviceId: string): Promise<MobilePushTestResult> {
    return (await this.pushRegistrar?.test(deviceId)) ?? { accepted: false, reason: 'unavailable' }
  }

  async unregisterPushDevice(deviceId: string): Promise<{ unregistered: boolean }> {
    return (await this.pushRegistrar?.unregister(deviceId)) ?? { unregistered: false }
  }

  /** The subset of these phones this host pushes itself, and whether a desktop is active here. */
  async coveredPushTokenDigests(request: Rpc.PushCoverageRequest): Promise<Rpc.PushCoverageResult> {
    const desktopAway = this.resolveDesktopAway(getRuntimeDesktopSurface())
    const covered = await this.pushRegistrar?.coveredTokenDigests(request)
    return { ...(covered ?? { coveredTokenDigests: [] }), desktopAway }
  }

  /** `bindForget` runs for a connection without a live report, before it is recorded. */
  reportDesktopClientPresence(
    connectionId: string,
    away: boolean,
    bindForget: (forget: () => void) => void
  ): void {
    if (!this.desktopClients.has(connectionId)) {
      bindForget(() => this.desktopClients.forget(connectionId))
    }
    this.desktopClients.report(connectionId, away, Date.now())
    if (!away && this.presence) {
      this.presence.abort()
      this.releasePresence(false)
    }
  }

  // Unknown must not silence phones; require fresh desktop/local activity. Headless serves use attached desktops, whose silence means away (#31570).
  private resolveDesktopAway(
    surface: ReturnType<typeof getRuntimeDesktopSurface>
  ): boolean | undefined {
    if (this.desktopClients.anyPresent(Date.now())) {
      return false
    }
    if (surface.requestDesktopAway) {
      return undefined
    }
    return surface.isAwayForMobileNotifications ? surface.isAwayForMobileNotifications() : true
  }

  onDispatched(listener: (event: MobileNotificationEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispatch(event: MobileNotificationEvent, retry?: Parameters<Recovery['defer']>[1]): void {
    const surface = getRuntimeDesktopSurface()
    if (event.type === 'notification') {
      if (this.attentionReads.covers({ ...event, origin: event.structuredOrigin })) {
        return
      }
      // Decide once before recording so reconnect and buffer eviction cannot reset cooldown.
      const legacySocketAllowed =
        event.desktopAllowed !== false &&
        (event.emittedAt === undefined ||
          reservePhoneAlertCooldown(
            this.legacyCooldown,
            JSON.stringify([
              event.executionHost,
              event.attentionKey ?? event.worktreeId ?? 'global'
            ]),
            event,
            event.emittedAt
          ) !== null)
      event = {
        ...event,
        legacySocketAllowed,
        desktopAway: this.resolveDesktopAway(surface)
      }
    }
    const recorded = recordMobileNotificationDelivery(
      this.replay,
      this.dismissalStore,
      event,
      this.pending,
      this.legacyCooldown,
      retry
    )
    if (!recorded) {
      return
    }
    if (this.presence) {
      if (recorded.type === 'dismiss') {
        if (!this.replay.dismissWhileHeld(recorded)) {
          this.presence.abort()
          this.releasePresence(undefined)
          this.publish(recorded)
        } else {
          // Send the dismissal fence without advancing the socket cursor past held alerts.
          const { notificationId, notificationEpoch, notificationSeq } = recorded
          this.publish({
            type: 'dismiss',
            notificationId,
            dismissedDelivery: recorded.dismissedDelivery ?? {
              notificationId,
              notificationEpoch,
              notificationSeq
            }
          })
        }
      }
      return
    }
    if (
      recorded.type === 'notification' &&
      recorded.desktopAway === undefined &&
      surface.requestDesktopAway
    ) {
      const controller = new AbortController()
      this.presence = controller
      this.replay.holdFrom(recorded.notificationSeq)
      void surface.requestDesktopAway(controller.signal).then((away) => {
        if (!controller.signal.aborted) {
          this.releasePresence(away)
        }
      })
      return
    }
    this.publish(recorded)
  }

  private releasePresence(away: boolean | undefined): void {
    this.presence = undefined
    for (const event of this.replay.releaseHeld(away)) {
      this.publish(event)
    }
  }

  private publish(event: MobileNotificationEvent): void {
    notify(this.listeners, (listener) => listener({ ...event }), 'mobile-notification')
  }

  getMissedSince(lastSeenSeq: number, epoch?: string) {
    return this.replay.getMissedSince(lastSeenSeq, epoch)
  }

  getEpoch(): string {
    return this.replay.epoch
  }

  /** What was announced and nothing has retired yet; survives a restart. */
  liveDeliveries = () => this.dismissalStore?.liveDeliveries() ?? []

  dismiss(notificationId: string): void {
    // Reads rebuild ids for alerts that never went out (chat panes, silenced workers); each would cost a silent push.
    if (this.dismissalStore && !this.dismissalStore.hasLiveDelivery(notificationId)) {
      return
    }
    this.dispatch({ type: 'dismiss', notificationId })
  }

  retireDelivery(delivery: DeliveredNotificationIdentity): void {
    this.dispatch({
      type: 'dismiss',
      notificationId: delivery.notificationId,
      dismissedDelivery: {
        notificationId: delivery.notificationId,
        notificationEpoch: delivery.notificationEpoch,
        notificationSeq: delivery.notificationSeq
      }
    })
  }

  /** Checks no reader: what a client read goes through `RuntimeEvents.acknowledgeOwnerAttention`. */
  acknowledgeAttention(
    acknowledgement: NotificationAttentionAcknowledgement,
    executionHost?: MobileNotificationDispatchEvent['executionHost']
  ): void {
    this.attentionReads.accept(acknowledgement, executionHost)
    for (const delivery of this.liveDeliveries()) {
      if (
        notificationWasAcknowledged(
          { ...delivery, origin: delivery.structuredOrigin },
          acknowledgement,
          executionHost
        )
      ) {
        this.retireDelivery(delivery)
      }
    }
  }

  reconcileStructuredPromptAttention(
    state: StructuredAttentionState,
    source?: 'desktop-queue'
  ): void {
    // A desktop answer can wait across reconnect while the same chat raises another prompt.
    const settled =
      source === 'desktop-queue' ? structuredPromptWasSettled : structuredPromptNoLongerPending
    const workspaceId = unscopeSharedFolderWorkspaceKey(state.scope.workspaceId)
    const next =
      workspaceId === state.scope.workspaceId
        ? state
        : { ...state, scope: { ...state.scope, workspaceId } }
    for (const delivery of this.liveDeliveries()) {
      if (settled(delivery.structuredOrigin, delivery.executionHost, next)) {
        this.retireDelivery(delivery)
      }
    }
  }

  reconcileStructuredQuestionAttention = this.pending.reconcile

  // Socket presentations are per delivery. Target the old sequence even across runtime restarts
  // so a late dismissal cannot remove the replacement.
  private retirePluginDeliveries(id: string): boolean {
    let retired = false
    for (const delivery of this.liveDeliveries()) {
      if (delivery.notificationId === id) {
        this.retireDelivery(delivery)
        retired = true
      }
    }
    return retired
  }

  dismissPlugin(pluginId: string, key: string): void {
    const id = pluginNotificationId(pluginId, key)
    if (!this.retirePluginDeliveries(id)) {
      this.dismiss(id)
    }
    getRuntimeDesktopSurface().removeNotifications?.(id, [id])
  }

  async dispatchPlugin(
    input: { pluginId: string; title: string; body?: string; key?: string },
    settings: NotificationSettings | undefined
  ): Promise<{ delivered: boolean }> {
    const title = `${input.pluginId}: ${input.title}`
    const body = input.body ?? ''
    const id = input.key && pluginNotificationId(input.pluginId, input.key)
    if (id) {
      this.retirePluginDeliveries(id)
    }
    let delivered: boolean | Promise<boolean> = false
    try {
      const surface = getRuntimeDesktopSurface()
      if (!mutesThisComputer(settings)) {
        delivered = surface.showNotification({ title, body, ...(id ? { id } : {}) })
      } else if (id) {
        surface.removeNotifications?.(id, [id])
      }
    } catch {
      // Headless runtimes still relay the notification to mobile clients.
    }
    this.dispatch({
      type: 'notification',
      source: 'plugin',
      title,
      body,
      ...(id ? { notificationId: id, attentionKey: id } : {})
    })
    return { delivered: await delivered }
  }

  /**
   * A banner here and a push to phones, under the notifications switch, once per cooldown for each id.
   * Phones get the 'plugin' source, which every gateway takes and which carries no agent state.
   */
  dispatchOwnerNotice(notice: OwnerNotice, settings: NotificationSettings | undefined): void {
    const now = Date.now()
    if (
      settings?.enabled === false ||
      !reserveNotificationCooldown(this.ownerNoticeCooldown, notice.id, now)
    ) {
      return
    }
    const { id, title, body, worktreeId, paneKey } = notice
    if (notice.desktop !== false && !mutesThisComputer(settings)) {
      const sound = settings && {
        id: getEffectiveNotificationSoundId(settings),
        volume: settings.customSoundVolume
      }
      try {
        void getRuntimeDesktopSurface().showNotification({ ...notice, sound })
      } catch {
        // Headless runtimes still relay the notice to phones.
      }
    }
    if (notice.phone === false) {
      return
    }
    this.dispatch({
      type: 'notification',
      emittedAt: now,
      source: 'plugin',
      title,
      body,
      ...(worktreeId ? { worktreeId } : {}),
      ...(paneKey ? { paneKey } : {}),
      notificationId: id,
      attentionKey: id
    })
  }
}
