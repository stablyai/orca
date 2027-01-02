import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'

const IDENTITY_ID = /^identity:wt2:([^:]+):/

/** The server an `identity:` id names as its workspace's host, or null for any other host. */
export function pluginWorkspaceRuntimeHost(
  workspaceId: string
): { hostId: ExecutionHostId; environmentId: string } | null {
  const encoded = IDENTITY_ID.exec(workspaceId)?.[1]
  if (!encoded) {
    return null
  }
  try {
    const host = parseExecutionHostId(decodeURIComponent(encoded))
    return host?.kind === 'runtime' ? { hostId: host.id, environmentId: host.environmentId } : null
  } catch {
    return null
  }
}
