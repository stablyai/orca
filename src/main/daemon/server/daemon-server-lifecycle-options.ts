import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import type { DaemonFileLog } from '../observability/daemon-file-log'

export type DaemonServerLifecycleOptions = {
  protocolVersion: number
  initialAdoptionTimeoutMs: number
  clock: {
    setTimeout(callback: () => void, delayMs: number): unknown
    clearTimeout(handle: unknown): void
    now(): number
  }
  endpoint: DaemonEndpointLifecycle
  log: DaemonFileLog
  isIdle: () => boolean
  disposeResources: () => Promise<void>
  onIdleShutdown: () => void
  onRpcShutdown: () => void
  onShutdownRequested: () => void
}
