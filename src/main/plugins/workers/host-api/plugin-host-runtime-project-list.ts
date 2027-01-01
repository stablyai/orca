import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { PLUGIN_PROJECT_LIST_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { projectPluginProjects, type PluginProjectRow } from './plugin-project-listing'

const PLUGIN_RUNTIME_PROJECT_LIST_TIMEOUT_MS = 3000

type PluginSkippedProjectHost = NonNullable<
  PluginHostResult<'project.list'>['skippedHosts']
>[number]

type PluginRuntimeProjectListing = {
  hostId: string
  projects: PluginProjectRow[]
  truncated: boolean
}

type PluginRuntimeProjectListings = {
  hosts: PluginRuntimeProjectListing[]
  skipped: PluginSkippedProjectHost[]
  hostsTruncated: boolean
}

type HostOutcome = PluginRuntimeProjectListing | PluginSkippedProjectHost
const TIMED_OUT = Symbol('timed out')

async function listHost(
  pairedHosts: PluginPairedRuntimeHosts,
  environmentId: string,
  signal: AbortSignal | undefined
): Promise<PluginRuntimeProjectListing | typeof TIMED_OUT> {
  signal?.throwIfAborted()
  const hostId = toRuntimeExecutionHostId(environmentId)
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(TIMED_OUT)
    }, PLUGIN_RUNTIME_PROJECT_LIST_TIMEOUT_MS)
    timer.unref?.()
  })
  const read = pairedHosts
    .call(
      environmentId,
      'repo.list',
      {},
      {
        timeoutMs: PLUGIN_RUNTIME_PROJECT_LIST_TIMEOUT_MS,
        signal: controller.signal
      }
    )
    .then((answer) => ({ hostId, ...projectPluginProjects(answer, hostId) }))
  try {
    return await Promise.race([read, deadline])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    read.catch(() => undefined)
  }
}

/** Paired hosts are isolated: one offline, slow or malformed server leaves the other rows usable. */
export async function listPluginRuntimeProjects(
  pairedHosts: PluginPairedRuntimeHosts | null | undefined,
  signal?: AbortSignal
): Promise<PluginRuntimeProjectListings> {
  if (!pairedHosts) {
    return { hosts: [], skipped: [], hostsTruncated: false }
  }
  signal?.throwIfAborted()
  let allHosts: Awaited<ReturnType<PluginPairedRuntimeHosts['list']>>
  try {
    allHosts = await pairedHosts.list()
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    // Discovery itself failed, so an empty list is partial rather than authoritative.
    return { hosts: [], skipped: [], hostsTruncated: true }
  }
  signal?.throwIfAborted()
  const environments = allHosts.slice(0, PLUGIN_PROJECT_LIST_LIMIT)
  const results = await Promise.all(
    environments.map(async ({ environmentId, offline }): Promise<HostOutcome> => {
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (offline) {
        return { hostId, reason: 'offline' as const }
      }
      try {
        const listing = await listHost(pairedHosts, environmentId, signal)
        return listing === TIMED_OUT ? { hostId, reason: 'timeout' as const } : listing
      } catch (error) {
        if (signal?.aborted) {
          throw error
        }
        return { hostId, reason: 'error' as const }
      }
    })
  )
  return {
    hosts: results.flatMap((result) => ('projects' in result ? [result] : [])),
    skipped: results.flatMap((result) => ('reason' in result ? [result] : [])),
    hostsTruncated: allHosts.length > environments.length
  }
}
