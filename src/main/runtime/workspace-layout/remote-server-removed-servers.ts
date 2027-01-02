import type { RemoteServerLayoutManager } from './remote-server-layout-client'

/** Drops what is stored for servers removed by the CLI, or while Orca was closed. */
export async function forgetServersExcept(
  layouts: RemoteServerLayoutManager,
  isKept: (environmentId: string) => boolean
): Promise<void> {
  const { partitions } = layouts
  await partitions.ready()
  const stored = [
    // A connected server may be newer than the caller's list.
    ...[...partitions.activePureEnvs].filter((id) => !layouts.isPureClientEnvironment(id)),
    ...partitions.listFrozenEnvironmentIds(),
    ...partitions.overlay.listEnvironmentIds()
  ]
  for (const id of new Set(stored)) {
    if (!isKept(id)) {
      layouts.forgetEnvironment(id, { removeLastSeen: true })
    }
  }
}
