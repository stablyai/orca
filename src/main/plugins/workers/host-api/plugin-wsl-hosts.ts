/** A WSL host of this computer that the sidebar lists. */
export type PluginWslHost = {
  environmentId: string
  /** Connected and awake. Any other host is never asked: a plugin must not start a distro. */
  running: boolean
  /** A running distro whose saved host connection has not reached Ready yet. */
  connecting?: boolean
}

/** The WSL hosts `workspace.list` reads; set by the desktop app, absent elsewhere. */
export type PluginWslHosts = {
  list(): Promise<readonly PluginWslHost[]>
  /** Hears connection-state changes without starting or waking a host. */
  onChanged?(listener: () => void): () => void
  /**
   * Where a recorded move took this computer's project; `environmentId` null when that host is not
   * listed. Rejects when the record is unreadable and the project may have moved.
   */
  movedTo(project: {
    repoId: string
    path: string
  }): Promise<{ environmentId: string | null } | null>
  /** One runtime method on a running host; rejects on its refusal, or once the host has stopped. */
  call(
    environmentId: string,
    method: string,
    params: unknown,
    options: { timeoutMs: number; signal: AbortSignal }
  ): Promise<unknown>
}

let hosts: PluginWslHosts | null = null

export function setPluginWslHosts(next: PluginWslHosts | null): void {
  hosts = next
}

export function getPluginWslHosts(): PluginWslHosts | null {
  return hosts
}
