import { installWindowVisibilityInterval } from '../../../lib/window-activity/window-visibility-interval'
import { onWebPageResume } from './web-page-resume'

const HEARTBEAT_INTERVAL_MS = 10_000
const HEARTBEAT_IDLE_MS = 25_000
const HEARTBEAT_PROBE_GRACE_MS = 20_000
// Browsers report only whole messages, so this must outlast a large one on a slow link.
const RESUME_PROBE_TIMEOUT_MS = 15_000
const RESUME_RECENT_FRAME_MS = 3_000

type WebRuntimeConnectionHeartbeatOptions = {
  now: () => number
  isDocumentVisible: () => boolean
  isConnected: () => boolean
  getSocket: () => WebSocket | null
  hasPendingRequests: () => boolean
  sendProbe: () => boolean
  handleDeadSocket: (socket: WebSocket) => void
}

export class WebRuntimeConnectionHeartbeat {
  lastInboundFrameAt = 0
  heartbeatProbeSentAt: number | null = null
  lastHeartbeatTickAt = 0
  private cleanup: (() => void) | null = null
  private lastShownAt = 0
  private resumeProbeTimer: number | null = null

  constructor(private readonly options: WebRuntimeConnectionHeartbeatOptions) {}

  noteInboundFrame(): void {
    this.lastInboundFrameAt = this.options.now()
    this.heartbeatProbeSentAt = null
    this.clearResumeProbe()
  }

  start(): void {
    this.clear()
    const now = this.options.now()
    this.lastInboundFrameAt = now
    this.lastHeartbeatTickAt = now
    this.heartbeatProbeSentAt = null
    const stopInterval = installWindowVisibilityInterval({
      run: () => this.runTick(),
      runOnVisible: () => this.rebaseline(),
      intervalMs: HEARTBEAT_INTERVAL_MS
    })
    const stopResumeWatch = onWebPageResume(() => this.probeAfterResume())
    this.cleanup = () => {
      stopInterval()
      stopResumeWatch()
    }
  }

  clear(): void {
    this.cleanup?.()
    this.cleanup = null
    this.heartbeatProbeSentAt = null
    this.clearResumeProbe()
  }

  runTick(): void {
    const now = this.options.now()
    const sinceLastTick = now - this.lastHeartbeatTickAt
    this.lastHeartbeatTickAt = now
    if (sinceLastTick >= HEARTBEAT_INTERVAL_MS * 2) {
      // A late tick means the computer slept with this page still visible.
      this.heartbeatProbeSentAt = null
      this.probeAfterResume()
      return
    }
    if (!this.options.isDocumentVisible()) {
      return
    }
    const socket = this.getLiveSocket()
    if (!socket || this.resumeProbeTimer !== null) {
      return
    }
    if (
      this.heartbeatProbeSentAt !== null &&
      now - this.heartbeatProbeSentAt >= HEARTBEAT_PROBE_GRACE_MS
    ) {
      socket.close()
      this.options.handleDeadSocket(socket)
      return
    }
    if (this.heartbeatProbeSentAt === null && now - this.lastInboundFrameAt >= HEARTBEAT_IDLE_MS) {
      // Arm before sending even if it fails; otherwise saturated/half-open sockets evade the dead-link deadline (#17817, #17823).
      this.heartbeatProbeSentAt = now
      this.options.sendProbe()
    }
  }

  private probeAfterResume(canExtend = true): void {
    const socket = this.getLiveSocket()
    // Repeated tab switches must not restart an outstanding probe.
    if (!socket || this.resumeProbeTimer !== null) {
      return
    }
    const sinceFrame = this.options.now() - this.lastInboundFrameAt
    if (sinceFrame >= 0 && sinceFrame < RESUME_RECENT_FRAME_MS) {
      return
    }
    this.armResumeDeadline(socket, canExtend)
    this.options.sendProbe()
  }

  private armResumeDeadline(socket: WebSocket, canExtend: boolean): void {
    const armedAt = this.options.now()
    this.resumeProbeTimer = window.setTimeout(() => {
      this.resumeProbeTimer = null
      if (this.getLiveSocket() !== socket) {
        return
      }
      const visible = this.options.isDocumentVisible()
      // After sleep probe again in the foreground. Hidden tabs keep the original probe.
      if (visible && this.options.now() - armedAt > RESUME_PROBE_TIMEOUT_MS * 1.5) {
        this.probeAfterResume(canExtend)
        return
      }
      // A backgrounded tab can have a queued reply. Give it one extra window, like pending work.
      const wasHidden = !visible || this.lastShownAt > armedAt
      if (canExtend && (wasHidden || this.options.hasPendingRequests())) {
        this.armResumeDeadline(socket, false)
        return
      }
      socket.close()
      this.options.handleDeadSocket(socket)
    }, RESUME_PROBE_TIMEOUT_MS)
  }

  private clearResumeProbe(): void {
    if (this.resumeProbeTimer !== null) {
      window.clearTimeout(this.resumeProbeTimer)
      this.resumeProbeTimer = null
    }
  }

  private getLiveSocket(): WebSocket | null {
    const socket = this.options.getSocket()
    return socket?.readyState === WebSocket.OPEN && this.options.isConnected() ? socket : null
  }

  private rebaseline(): void {
    this.lastHeartbeatTickAt = this.options.now()
    this.lastShownAt = this.lastHeartbeatTickAt
    this.heartbeatProbeSentAt = null
  }
}
