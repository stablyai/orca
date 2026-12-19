import { PLUGIN_WORKSPACE_LIST_LIMIT } from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { pluginRuntimeWorkspaceId } from './plugin-runtime-workspace-id'
import {
  projectPluginWorkspaceListing,
  type PluginWorkspaceListing
} from './plugin-workspace-listing-rows'

/** Each paired server's whole budget for its three reads. Why 3 s: a reachable server answers
 *  in well under a second, and `workspace.list` must not wait on an unreachable one. */
export const PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS = 3000

export type PluginSkippedHost = NonNullable<
  PluginHostResult<'workspace.list'>['skippedHosts']
>[number]

export type PluginRuntimeHostListing = { hostId: string; listing: PluginWorkspaceListing }

export type PluginRuntimeWorkspaceListings = {
  hosts: PluginRuntimeHostListing[]
  skipped: PluginSkippedHost[]
}

type HostOutcome = PluginRuntimeHostListing | PluginSkippedHost

const TIMED_OUT = Symbol('timed out')

async function listHost(
  pairedHosts: PluginPairedRuntimeHosts,
  environmentId: string,
  signal: AbortSignal | undefined
): Promise<PluginWorkspaceListing | typeof TIMED_OUT> {
  const hostId = toRuntimeExecutionHostId(environmentId)
  // An already-aborted signal never fires its abort event, so a cancel that landed while the host
  // list was read must stop here, as a cancel mid-read does (the read fails).
  signal?.throwIfAborted()
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  // Settles at the budget even when a transport ignores the abort.
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(TIMED_OUT)
    }, PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS)
  })
  const options = { timeoutMs: PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS, signal: controller.signal }
  const call = (method: string, params: unknown): Promise<unknown> =>
    pairedHosts.call(environmentId, method, params, options)
  const read = Promise.all([
    call('worktree.list', { limit: PLUGIN_WORKSPACE_LIST_LIMIT }),
    call('repo.list', {}),
    call('folderWorkspace.list', undefined)
  ]).then(([listed, repos, folders]) =>
    projectPluginWorkspaceListing(
      { listed, repos, folders },
      {
        worktree: (worktree) => ({
          id: pluginRuntimeWorkspaceId(environmentId, worktree.id),
          hostId,
          // This Orca's `project.list` does not list a paired server's repositories.
          projectId: null
        }),
        folder: (folder) => ({
          id: pluginRuntimeWorkspaceId(environmentId, folderWorkspaceKey(folder.id)),
          hostId
        })
      }
    )
  )
  try {
    return await Promise.race([read, deadline])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    // A losing read must not surface as an unhandled rejection.
    read.catch(() => undefined)
  }
}

/**
 * The workspaces of every paired Orca server the sidebar lists, each named by its `runtime:` host.
 * Servers are read in parallel within their own budget; one that is known offline is not dialed,
 * and one that times out, fails or answers malformed data is reported in `skipped`, never thrown.
 */
export async function listPluginRuntimeWorkspaces(
  pairedHosts: PluginPairedRuntimeHosts | null | undefined,
  signal?: AbortSignal
): Promise<PluginRuntimeWorkspaceListings> {
  if (!pairedHosts) {
    return { hosts: [], skipped: [] }
  }
  if (signal?.aborted) {
    return { hosts: [], skipped: [] }
  }
  const environments = await pairedHosts.list().catch(() => [])
  const results = await Promise.all(
    environments.map(async ({ environmentId, offline }): Promise<HostOutcome> => {
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (offline) {
        return { hostId, reason: 'offline' as const }
      }
      try {
        const listing = await listHost(pairedHosts, environmentId, signal)
        return listing === TIMED_OUT ? { hostId, reason: 'timeout' as const } : { hostId, listing }
      } catch {
        return { hostId, reason: 'error' as const }
      }
    })
  )
  return {
    hosts: results.flatMap((result) => ('listing' in result ? [result] : [])),
    skipped: results.flatMap((result) => ('reason' in result ? [result] : []))
  }
}
