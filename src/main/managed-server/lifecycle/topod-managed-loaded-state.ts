// Boot-time callers reach managed-server state through here so the stack stays lazy until first use.
// Each stateful module registers itself on load; until then it holds no tunnels or failures to act on.

type ManagedTunnelsHandle = {
  shutdown: () => Promise<void>
  close: (environmentId: string) => Promise<void>
  recoverAfterHostResume: (
    userDataPath: string,
    options: { attempts: number; timeoutMs: number }
  ) => Promise<void>
}

type FailureForgetter = (userDataPath: string, environmentId: string) => void

let managedTunnels: ManagedTunnelsHandle | null = null
const failureForgetters = new Set<FailureForgetter>()

export function noteManagedTopodTunnelsLoaded(handle: ManagedTunnelsHandle): void {
  managedTunnels = handle
}

export function loadedManagedTopodTunnels(): ManagedTunnelsHandle | null {
  return managedTunnels
}

export function onForgetManagedTopodAutomaticFailures(forget: FailureForgetter): void {
  failureForgetters.add(forget)
}

/** Explicit connect clears recent repair failures and re-arms automatic starts. */
export function forgetManagedTopodAutomaticFailures(
  userDataPath: string,
  environmentId: string
): void {
  for (const forget of failureForgetters) {
    forget(userDataPath, environmentId)
  }
}
