import {
  BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS,
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL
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
  const onProfileOwnerChanged = (event: { sender: { id: number } }, owned?: unknown): void => {
    if (event.sender.id !== 0) {
      return
    }
    telemetry.onProfileOwnerChanged(owned)
  }
  registrar.on(BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL, telemetry.onMainWindowLoaded)
  registrar.on(BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL, onProfileOwnerChanged)
  return () => {
    for (const channel of BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
    registrar.removeHandler?.(BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL)
    registrar.removeListener?.(
      BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
      telemetry.onMainWindowLoaded
    )
    registrar.removeListener?.(
      BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
      onProfileOwnerChanged
    )
  }
}
