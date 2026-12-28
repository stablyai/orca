import type {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from './runtime-environment-transport-routing'

export type DesktopServerCalls = {
  revision(selector: string, signal?: AbortSignal): Promise<number>
  call: typeof callRuntimeEnvironment
  subscribe: (
    revision: number,
    ...args: Parameters<typeof subscribeRuntimeEnvironment>
  ) => ReturnType<typeof subscribeRuntimeEnvironment>
}

// Only the backend desktop installs a client. Both the normal desktop and the core own their calls.
export let desktopServerCalls: DesktopServerCalls | undefined

export function installDesktopServerCalls(client: DesktopServerCalls): void {
  desktopServerCalls = client
}
