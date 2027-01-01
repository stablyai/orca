import { PLUGIN_WORKSPACE_LIST_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import {
  projectPluginWorkspaceListing,
  type PluginWorkspaceListing,
  type PluginListingHost
} from './plugin-workspace-listing-rows'

/** Each host's whole budget for its three reads: `workspace.list` must not wait on a stuck one. */
const PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS = 3000

type SkippedHost = NonNullable<PluginHostResult<'workspace.list'>['skippedHosts']>[number]
type HostListing = { hostId: string; listing: PluginWorkspaceListing }

export type PluginRuntimeWorkspaceListings = { hosts: HostListing[]; skipped: SkippedHost[] }

const TIMED_OUT = Symbol('timed out')

async function listHost(
  source: Pick<PluginPairedRuntimeHosts, 'call'>,
  host: PluginListingHost,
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
    }, PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS)
  })
  const call = (method: string, params: unknown): Promise<unknown> =>
    source.call(host.environmentId, method, params, {
      timeoutMs: PLUGIN_RUNTIME_HOST_LIST_TIMEOUT_MS,
      signal: controller.signal
    })
  const read = Promise.all([
    call('worktree.list', { limit: PLUGIN_WORKSPACE_LIST_LIMIT }),
    call('repo.list', {}),
    call('folderWorkspace.list', undefined)
  ]).then(([listed, repos, folders]) =>
    projectPluginWorkspaceListing({ listed, repos, folders }, host)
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

/** Read all reachable hosts in parallel, with a separate deadline per host. */
export async function listPluginRuntimeWorkspaces(
  source: PluginPairedRuntimeHosts | null | undefined,
  signal?: AbortSignal,
  kind: PluginListingHost['kind'] = 'paired'
): Promise<PluginRuntimeWorkspaceListings> {
  const listed = source && !signal?.aborted ? await source.list().catch(() => []) : []
  const results = await Promise.all(
    listed.map(async ({ environmentId, offline }): Promise<HostListing | SkippedHost> => {
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (!source || offline) {
        return { hostId, reason: 'offline' }
      }
      const listing = await listHost(source, { kind, environmentId }, signal).catch(() => null)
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
