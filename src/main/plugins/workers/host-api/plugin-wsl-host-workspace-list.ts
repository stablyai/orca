import { PLUGIN_WORKSPACE_LIST_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'
import type { PluginWslHosts } from './plugin-wsl-hosts'
import {
  projectPluginWorkspaceListing,
  type PluginWorkspaceListing
} from './plugin-workspace-listing-rows'

/** Each host's whole budget for its three reads: `workspace.list` must not wait on a stuck one. */
const WSL_HOST_LIST_TIMEOUT_MS = 3000

type SkippedHost = NonNullable<PluginHostResult<'workspace.list'>['skippedHosts']>[number]
type HostListing = { hostId: string; listing: PluginWorkspaceListing }

export type PluginWslHostListings = { hosts: HostListing[]; skipped: SkippedHost[] }

const TIMED_OUT = Symbol('timed out')

async function listHost(
  wslHosts: PluginWslHosts,
  environmentId: string,
  signal: AbortSignal | undefined
): Promise<PluginWorkspaceListing | typeof TIMED_OUT> {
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
    }, WSL_HOST_LIST_TIMEOUT_MS)
  })
  const call = (method: string, params: unknown): Promise<unknown> =>
    wslHosts.call(environmentId, method, params, {
      timeoutMs: WSL_HOST_LIST_TIMEOUT_MS,
      signal: controller.signal
    })
  const read = Promise.all([
    call('worktree.list', { limit: PLUGIN_WORKSPACE_LIST_LIMIT }),
    call('repo.list', {}),
    call('folderWorkspace.list', undefined)
  ]).then(([listed, repos, folders]) =>
    projectPluginWorkspaceListing(
      { listed, repos, folders },
      toRuntimeExecutionHostId(environmentId)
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

/** The workspaces of this computer's running WSL hosts. A host that is not running is not asked;
 *  it, and one that times out or fails, is reported in `skipped`, never thrown. */
export async function listPluginWslHostWorkspaces(
  wslHosts: PluginWslHosts | null | undefined,
  signal?: AbortSignal
): Promise<PluginWslHostListings> {
  const listed = wslHosts && !signal?.aborted ? await wslHosts.list().catch(() => []) : []
  const results = await Promise.all(
    listed.map(async ({ environmentId, running }): Promise<HostListing | SkippedHost> => {
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (!wslHosts || !running) {
        return { hostId, reason: 'offline' }
      }
      const listing = await listHost(wslHosts, environmentId, signal).catch(() => null)
      return listing === null || listing === TIMED_OUT
        ? { hostId, reason: listing === null ? 'error' : 'timeout' }
        : { hostId, listing }
    })
  )
  return {
    hosts: results.flatMap((result) => ('listing' in result ? [result] : [])),
    skipped: results.flatMap((result) => ('reason' in result ? [result] : []))
  }
}
