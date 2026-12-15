import type {
  RelayConnectionOpenMessage,
  RelayHostHelloAckMessage
} from '../control-channel/relay-control-protocol'
import type { RelayObservedOpens } from './relay-observed-opens'

// ws dispatches every frame of one TCP read before `await control.connect()` resumes, so a
// conn-open sharing a read with host-hello-ack reaches the origin before activate() has set that
// control's data origin and generation (STA-16064). Such frames wait here until activation.
// Weak: a control that never activates (race loser, failed failover) drops what it held.
export class RelayPreActivationOpens<Control extends object> {
  // Controls activated at least once: a retired predecessor still dials at once, as before.
  private readonly activated = new WeakSet<Control>()
  private readonly held = new WeakMap<Control, RelayConnectionOpenMessage[]>()

  /** True when the conn-open may dial now; otherwise it is held for the control's activation. */
  admit(control: Control, message: RelayConnectionOpenMessage): boolean {
    if (this.activated.has(control)) {
      return true
    }
    const held = this.held.get(control) ?? []
    held.push(message)
    this.held.set(control, held)
    return false
  }

  /**
   * What an activation dials, in order: the ack's pending attaches (rotation, rebind and failover
   * must replay them because conn-open was emitted only once), then the conn-opens this control
   * delivered before it was activated. Skips ids the ack lists as active, already dialled, or
   * already chosen here.
   */
  activate(
    control: Control,
    ack: RelayHostHelloAckMessage,
    observedOpens: RelayObservedOpens,
    dialled: (connId: string) => boolean
  ): RelayConnectionOpenMessage[] {
    this.activated.add(control)
    const held = this.held.get(control) ?? []
    this.held.delete(control)
    const skip = new Set(ack.activeConnIds)
    const dials: RelayConnectionOpenMessage[] = []
    const choose = (message: RelayConnectionOpenMessage): void => {
      if (!skip.has(message.connId) && !dialled(message.connId)) {
        skip.add(message.connId)
        dials.push(message)
      }
    }
    for (const pending of ack.pendingConns) {
      if (skip.has(pending.connId) || dialled(pending.connId)) {
        continue
      }
      const message = observedOpens.pendingConnectionOpen(pending)
      if (!message) {
        console.warn('[relay] pending connection not replayable: relay stated no kind/device')
        continue
      }
      choose(message)
    }
    held.forEach(choose)
    return dials
  }
}
