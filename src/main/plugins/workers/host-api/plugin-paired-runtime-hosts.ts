/** A paired Orca server the desktop sidebar lists. */
export type PluginPairedRuntimeHost = {
  environmentId: string
  /** Known unreachable without dialing: disconnected by the person, retired or blocked. */
  offline: boolean
}

type PluginPairedRuntimeCallOptions = {
  signal: AbortSignal
  timeoutMs: number
}

type PluginPairedRuntimeEffectOptions = {
  signal?: AbortSignal
  /** Re-checks plugin consent after reconnecting and immediately before the request is sent. */
  beforeEffect(): void
}

/** Paired Orca servers available to plugin host methods; absent outside the desktop app. */
export type PluginPairedRuntimeHosts = {
  list(): Promise<readonly PluginPairedRuntimeHost[]>
  /** A bounded poll that never wakes a host. */
  call(
    environmentId: string,
    method: string,
    params: unknown,
    options: PluginPairedRuntimeCallOptions
  ): Promise<unknown>
  /** An explicit plugin mutation, allowed to wake an idle WSL host. */
  effect(
    environmentId: string,
    method: string,
    params: unknown,
    options: PluginPairedRuntimeEffectOptions
  ): Promise<unknown>
}

let hosts: PluginPairedRuntimeHosts | null = null

export function setPluginPairedRuntimeHosts(next: PluginPairedRuntimeHosts | null): void {
  hosts = next
}

export function getPluginPairedRuntimeHosts(): PluginPairedRuntimeHosts | null {
  return hosts
}
