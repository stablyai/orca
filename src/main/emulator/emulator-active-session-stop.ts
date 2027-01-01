import type { EmulatorBackend, EmulatorBackendKind } from './backends/emulator-backend'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'

export type ActiveEmulatorStopOptions = { shutdownDevice?: boolean; managedOnly?: boolean }

export async function stopActiveEmulatorForWorktree(
  {
    sessionRegistry,
    startLeases,
    backendForKind
  }: {
    sessionRegistry: EmulatorSessionRegistry
    startLeases: EmulatorStartLeaseRegistry
    backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
  },
  worktreeId: string,
  options: ActiveEmulatorStopOptions
): Promise<string | null> {
  const key = sessionRegistry.getActiveSessionKey(worktreeId)
  if (!key) {
    return null
  }
  const session = sessionRegistry.getSession(key)
  sessionRegistry.unregisterWorktree(worktreeId)
  if (!session || (options.managedOnly && !session.managed)) {
    return null
  }
  if (sessionRegistry.hasActiveWorktreeForSession(key)) {
    return session.deviceUdid
  }
  const backend = backendForKind(session.backend)
  if (!backend) {
    return null
  }
  const sessionInfo = sessionRegistry.toSessionInfo(session)
  await startLeases.cleanupWhenIdle(
    backend,
    sessionInfo,
    (info) => sessionRegistry.hasActiveWorktreeForSession(info.deviceUdid),
    {
      includeOrphaned: !options.managedOnly,
      shutdownDevice: options.shutdownDevice
    }
  )
  if (!sessionRegistry.hasActiveWorktreeForSession(key)) {
    sessionRegistry.clearSessionAndWorktrees(key)
  }
  return session.deviceUdid
}
