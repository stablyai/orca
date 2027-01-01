import type {
  ServerPairing,
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from './runtime-environment-transport-routing'

export type DesktopServerCalls = {
  call: typeof callRuntimeEnvironment
  subscribe: (
    pairing: ServerPairing,
    ...args: Parameters<typeof subscribeRuntimeEnvironment>
  ) => ReturnType<typeof subscribeRuntimeEnvironment>
}

// Only the backend desktop installs a client. Both the normal desktop and the core own their calls.
export let desktopServerCalls: DesktopServerCalls | undefined

export function installDesktopServerCalls(client: DesktopServerCalls | undefined): void {
  desktopServerCalls = client
}
