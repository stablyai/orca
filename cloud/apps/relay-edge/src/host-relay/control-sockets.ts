// The host's control sockets and what is attached to each (it survives hibernation): who is seated,
// when each last spoke, and sending to and closing them.
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import type { Control, ControlAttachment } from './control-attachment'

const WEBSOCKET_OPEN = 1
// How long a silent keepalive control has to answer the relay ping before it is closed.
export const KEEPALIVE_PROBE_MS = 10_000

// Sockets without a readyState (older test doubles) count as open.
export function socketOpen(ws: WebSocket): boolean {
  return typeof ws.readyState !== 'number' || ws.readyState === WEBSOCKET_OPEN
}

type HibernatedSockets = Pick<
  DurableObjectState,
  'getWebSockets' | 'getWebSocketAutoResponseTimestamp'
>

export class ControlSockets {
  constructor(
    private readonly runtime: HibernatedSockets,
    private readonly env: Env
  ) {}

  all(): WebSocket[] {
    return this.runtime.getWebSockets()
  }

  controls(): WebSocket[] {
    return this.runtime.getWebSockets('control')
  }

  // A socket whose attachment is cleared is already gone (closing, still listed): drain and export
  // both ignore it, so a just-drained desktop does not make the export that follows answer busy.
  live(): WebSocket[] {
    return this.controls().filter((ws) => this.attachment(ws) !== null)
  }

  otherActive(ws: WebSocket): WebSocket[] {
    return this.controls().filter((s) => s !== ws && this.attachment(s)?.phase === 'active')
  }

  // A socket the relay already closed stays listed while the peer never answers the close (a
  // stalled path): skip it, and prefer the newest seat, so phones never go to a dead control.
  active(): Control | null {
    let best: Control | null = null
    for (const ws of this.controls()) {
      const a = this.attachment(ws)
      if (a?.k !== 'control' || a.phase !== 'active' || !socketOpen(ws)) {
        continue
      }
      if (!best || (a.activeAt ?? 0) > (best.a.activeAt ?? 0)) {
        best = { ws, a }
      }
    }
    return best
  }

  attachment(ws: WebSocket): ControlAttachment | null {
    return (ws.deserializeAttachment() as ControlAttachment | null) ?? null
  }

  attach(ws: WebSocket, a: ControlAttachment): void {
    ws.serializeAttachment(a)
  }

  // A closing socket is still listed; cleared, it no longer counts as live.
  detach(ws: WebSocket): void {
    ws.serializeAttachment(null)
  }

  // Host-sent keepalive in use for this control (and not switched off since it was offered).
  keepalive(a: ControlAttachment): boolean {
    return a.clientKeepalive === true && edgeConfig(this.env).clientKeepalive
  }

  // Last sign of life: any frame that woke the object, or a keepalive the runtime answered.
  lastSeen(ws: WebSocket, a: ControlAttachment): number {
    const answered = this.runtime.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
    return Math.max(a.lastPongAt ?? 0, answered)
  }

  send(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      // Socket already closing.
    }
  }

  close(ws: WebSocket, code: number, reason: string): void {
    metric(this.env, 'refuse', 1, `control:${code}`, [], reason, this.attachment(ws)?.place)
    try {
      ws.close(code, reason)
    } catch {
      // Already closed.
    }
  }

  // Closes a control that a newer one replaced, unseating it first: a close the peer never
  // answers must not leave it looking active.
  retire(ws: WebSocket, code: number, reason: string): void {
    const a = this.attachment(ws)
    if (a?.k === 'control' && a.phase === 'active') {
      metric(this.env, 'control_close', 1, String(code), [], '', a.place)
    }
    this.detach(ws)
    this.close(ws, code, reason)
  }
}
