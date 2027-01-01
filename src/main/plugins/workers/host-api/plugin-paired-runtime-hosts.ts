/** A paired Orca server the sidebar lists. */
export type PluginPairedRuntimeHost = {
  environmentId: string
  /** Known unreachable without dialing: disconnected by the person, or its last probe failed. */
  offline: boolean
}

/** The paired Orca servers `workspace.list` reads; set by the desktop app, absent elsewhere. */
export type PluginPairedRuntimeHosts = {
  list(): Promise<readonly PluginPairedRuntimeHost[]>
  /** One runtime method on that server, as a poll (never a wake); rejects on its refusal. */
  call(
    environmentId: string,
    method: string,
    params: unknown,
    options: { timeoutMs: number; signal: AbortSignal }
  ): Promise<unknown>
}

let hosts: PluginPairedRuntimeHosts | null = null

export function setPluginPairedRuntimeHosts(next: PluginPairedRuntimeHosts | null): void {
  hosts = next
}

export function getPluginPairedRuntimeHosts(): PluginPairedRuntimeHosts | null {
  return hosts
}
