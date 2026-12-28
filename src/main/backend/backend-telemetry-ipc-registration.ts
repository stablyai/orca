import {
  BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS,
  BACKEND_TELEMETRY_MAIN_TRACK_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL
} from '#shared/backend/backend-telemetry-ipc-channels'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import type { Store } from '../persistence/loading-store/store'
import type { BackendTelemetryHost } from './backend-telemetry-host'

/** Registers backend telemetry IPC handlers and window-loaded listener on the core IPC host. */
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
  const onMainTrack = (
    event: { sender: { id: number } },
    name?: unknown,
    props?: unknown
  ): void => {
    if (event.sender.id !== 0) {
      return
    }
    telemetry.onMainTrack(name, props)
  }
  registrar.on(BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL, telemetry.onMainWindowLoaded)
  registrar.on(BACKEND_TELEMETRY_MAIN_TRACK_NOTIFY_CHANNEL, onMainTrack)
  return () => {
    for (const channel of BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
    registrar.removeListener?.(
      BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
      telemetry.onMainWindowLoaded
    )
    registrar.removeListener?.(BACKEND_TELEMETRY_MAIN_TRACK_NOTIFY_CHANNEL, onMainTrack)
  }
}
