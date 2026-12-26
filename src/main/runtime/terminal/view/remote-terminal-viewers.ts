import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { TerminalViewerDevices } from '../layout/terminal-viewer-devices'
import type { RuntimeTerminalViewSubscribers } from './runtime-terminal-view-subscribers'
import type { PtyLifecycleGenerations } from '../lifecycle/pty-lifecycle-generations'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { PhoneViewers } from '../layout/phone-viewers'

/** The client viewing a terminal: its device, and whether it rebinds when the host replaces the
 *  pane's terminal. */
export type RemoteTerminalViewer = { deviceId: string | undefined; followsHostRespawn: boolean }

export type RemoteTerminalViewersHost = {
  hasPty(ptyId: string): boolean
  getController(): RuntimePtyController | null
  getPhones(): PhoneViewers
  /** Queued input of a phone that left is still being written. */
  isPhoneInputDraining(ptyId: string, clientId: string): boolean
  readLastAttentionInputAt(ptyId: string): number | null
}

/** Knows which other devices show each terminal, and which one answers its queries. */
export class RemoteTerminalViewers {
  private readonly devices = new TerminalViewerDevices()

  constructor(
    private readonly host: RemoteTerminalViewersHost,
    private readonly subscribers: RuntimeTerminalViewSubscribers,
    private readonly drivers: RuntimeTerminalDriverController,
    private readonly generations: PtyLifecycleGenerations
  ) {}

  /** Remote views own delivered query replies; paused streams and unelected phones leave them to main. Release is idempotent. */
  register(
    ptyId: string,
    isOutputPaused?: () => boolean,
    mobileClientId?: string,
    /** Only for views that pause output while their pane is hidden, so "unpaused" means on screen. */
    reportsHiddenPane = false,
    viewer?: RemoteTerminalViewer
  ): () => void {
    if (viewer?.deviceId) {
      this.devices.record(viewer.deviceId, ptyId)
    }
    const isSilent =
      mobileClientId === undefined
        ? isOutputPaused
        : () => isOutputPaused?.() === true || !this.isPhoneReplyAuthority(ptyId, mobileClientId)
    return this.subscribers.registerRemote(
      ptyId,
      isSilent,
      reportsHiddenPane ? isOutputPaused : undefined,
      viewer?.followsHostRespawn === true
    )
  }

  /**
   * A departed device's xterm never blurred; tell PTYs that no remote viewer or local pane still
   * shows. A remaining view whose pane is hidden already blurred, so it does not hold focus.
   */
  reportFocusLost(deviceClientId: string): void {
    for (const ptyId of this.devices.takeDeparted(deviceClientId)) {
      const generation = this.host.hasPty(ptyId)
        ? this.generations.of(ptyId)
        : this.generations.peek(ptyId)
      const reportLost = () => {
        if (
          this.generations.peek(ptyId) === generation &&
          !this.subscribers.mayBeShownRemotely(ptyId) &&
          this.host.getController()?.hasRendererSerializer?.(ptyId) !== true
        ) {
          void this.host.getController()?.reportFocusLost?.(ptyId)
        }
      }
      const soft = this.host.getPhones().softLeavers.get(ptyId)
      const driver = this.drivers.get(ptyId)
      const draining =
        driver.kind === 'mobile'
          ? this.host.getPhones().subscribers.get(ptyId)?.get(driver.clientId)
          : undefined
      // Subscription grace still authorizes queued mobile input; blur when that grace ends.
      if (draining && this.host.isPhoneInputDraining(ptyId, draining.clientId)) {
        draining.reportFocusLost = reportLost
      } else if (soft && driver.kind === 'mobile' && driver.clientId === soft.clientId) {
        soft.reportFocusLost = reportLost
      } else {
        reportLost()
      }
    }
  }

  /** Whether any viewer other than this host's own window shows the PTY, or the user last typed or clicked in it, from any client. */
  attention(ptyId: string): RuntimeTerminalAttention {
    return {
      shownRemotely:
        this.drivers.get(ptyId).kind === 'mobile' || this.subscribers.isShownRemotely(ptyId),
      lastInputAt: this.host.readLastAttentionInputAt(ptyId)
    }
  }

  isPhoneReplyAuthority(ptyId: string, clientId: string): boolean {
    // Why: a passive phone watching desktop-sized output must not race the
    // desktop xterm. Mobile becomes reply authority only with the mobile floor.
    if (this.drivers.get(ptyId).kind !== 'mobile') {
      return false
    }
    const subscribers = this.host.getPhones().subscribers.get(ptyId)
    if (!subscribers) {
      return false
    }
    // Why: soft-leave resubscribe preserves the original subscription time but
    // reinserts the record. Elect fitted responders from that stable age, not
    // mutable Map order or passive desktop-mode watchers.
    let earliest: { clientId: string; subscribedAt: number } | null = null
    for (const subscriber of subscribers.values()) {
      if (!subscriber.wasResizedToPhone) {
        continue
      }
      if (earliest === null || subscriber.subscribedAt < earliest.subscribedAt) {
        earliest = subscriber
      }
    }
    return earliest?.clientId === clientId
  }
}
