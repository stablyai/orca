import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

export type WorkspacePathResolvers = Pick<
  StructuredAgentSessionHostDeps,
  'resolveWorkspacePath' | 'createWorkspacePathResolver'
>

/** Resolve owned chat directories in waves while sharing one runtime catalog/metadata lookup across waves. */
export function createOwnedChatDirectoryWaveResolver(
  resolvers: WorkspacePathResolvers | undefined,
  concurrency: number
): (workspaceIds: readonly string[]) => Promise<Map<string, string | null>> {
  let sharedResolver: ((workspaceId: string) => Promise<string | null>) | undefined
  let sharedResolverInitFailed = false

  const resolveBatch = async (
    workspaceIds: readonly string[]
  ): Promise<ReadonlyMap<string, string | null> | null> => {
    if (workspaceIds.length === 0 || !resolvers) {
      return new Map()
    }
    if (resolvers.createWorkspacePathResolver) {
      if (sharedResolverInitFailed) {
        return null
      }
      if (!sharedResolver) {
        try {
          sharedResolver = resolvers.createWorkspacePathResolver()
        } catch {
          sharedResolverInitFailed = true
          return null
        }
      }
      const resolved = new Map<string, string | null>()
      let failed = false
      await forEachWithConcurrency(workspaceIds, concurrency, async (workspaceId) => {
        if (failed) {
          return
        }
        try {
          resolved.set(workspaceId, await sharedResolver!(workspaceId))
        } catch {
          // Unexpected runtime failure fails closed rather than dropping taskFolderRoot/folder paths.
          failed = true
        }
      })
      return failed ? null : resolved
    }
    const resolveOne = resolvers.resolveWorkspacePath
    if (!resolveOne) {
      return new Map()
    }
    const resolved = new Map<string, string | null>()
    await forEachWithConcurrency(workspaceIds, concurrency, async (workspaceId) => {
      resolved.set(workspaceId, await resolveOne(workspaceId).catch(() => null))
    })
    return resolved
  }

  return async (workspaceIds: readonly string[]): Promise<Map<string, string | null>> => {
    const result = new Map<string, string | null>()
    if (workspaceIds.length === 0) {
      return result
    }
    const firstPass = await resolveBatch(workspaceIds)
    if (firstPass === null) {
      for (const workspaceId of workspaceIds) {
        result.set(workspaceId, null)
      }
      return result
    }
    const physicalFallbacks = new Set<string>()
    for (const workspaceId of workspaceIds) {
      if (firstPass.get(workspaceId)) {
        continue
      }
      const physical = physicalWorkspaceOf(workspaceId)
      if (physical !== workspaceId && !firstPass.has(physical)) {
        physicalFallbacks.add(physical)
      }
    }
    const secondPass =
      physicalFallbacks.size > 0
        ? await resolveBatch([...physicalFallbacks])
        : new Map<string, string | null>()
    if (secondPass === null) {
      for (const workspaceId of workspaceIds) {
        result.set(workspaceId, null)
      }
      return result
    }
    for (const workspaceId of workspaceIds) {
      const physical = physicalWorkspaceOf(workspaceId)
      const raw =
        firstPass.get(workspaceId) ||
        (physical !== workspaceId
          ? firstPass.get(physical) || secondPass.get(physical) || null
          : null) ||
        splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ||
        null
      result.set(workspaceId, raw?.trim() || null)
    }
    return result
  }
}
