import {
  BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS,
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
} from '#shared/backend/backend-telemetry-ipc-channels'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import type { Store } from '../persistence/loading-store/store'
import type { BackendTelemetryHost } from './backend-telemetry-host'

/** Registers backend telemetry IPC handlers and main-only control listeners on the core IPC host. */
export function registerBackendTelemetryIpcHandlers(args: {
  store: Store
  registrar: AgentHookIpcRegistrar
  telemetry: BackendTelemetryHost
}): () => void {
  const { store, registrar, telemetry } = args
  registerTelemetryHandlers(store, {
    registrar,
    hasInstalledBrowserExtensions: telemetry.hasInstalledBrowserExtensions
  })
  registrar.handle(
    BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
    (event, name?: unknown, props?: unknown): boolean =>
      event.sender.id === 0 ? telemetry.onMainTrack(name, props) : false
  )
  return () => {
    for (const channel of BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
    registrar.removeHandler?.(BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL)
  }
}
