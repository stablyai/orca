import {
  canonicalExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { PluginHostCallScope } from './plugin-host-call-scope'
import { PluginHostCallError, PluginRuntimeCallError } from './plugin-host-call-scope'
import { pluginRuntimeFailure, type PluginRuntimeRpc } from './plugin-host-runtime-call'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { pluginProjectListAnswer } from './plugin-project-listing'

export type PluginRuntimeProjectTarget = {
  id: string
  kind: 'git' | 'folder'
  hostId: `runtime:${string}`
  environmentId: string
}

/** A plugin-authorized RPC to one paired host, with consent checked again at dispatch. */
export function pluginPairedRuntimeRpc(
  pairedHosts: PluginPairedRuntimeHosts,
  environmentId: string,
  scope: PluginHostCallScope
): PluginRuntimeRpc {
  return async (method, params, options) => {
    scope.assertActive()
    const signal = options?.signal ?? scope.signal
    try {
      return await pairedHosts.effect(environmentId, method, params, {
        ...(signal ? { signal } : {}),
        beforeEffect: () => {
          scope.assertActive()
          options?.beforeEffect?.()
        }
      })
    } catch (error) {
      const failure = pluginRuntimeFailure(error)
      // A bare transport failure has no runtime refusal code; make it retryably unavailable.
      throw failure instanceof PluginRuntimeCallError &&
        failure.code === 'action_failed' &&
        !(error instanceof Error && 'code' in error)
        ? new PluginRuntimeCallError(
            'unavailable',
            'the selected host is unavailable',
            undefined,
            error instanceof Error ? error.message : undefined,
            { cause: error }
          )
        : failure
    }
  }
}

/** Resolves only the canonical `runtime:` host spelling that `project.list` returned. */
export async function resolvePluginRuntimeProject(
  pairedHosts: PluginPairedRuntimeHosts | null | undefined,
  call: PluginRuntimeRpc,
  projectId: string,
  hostId: string
): Promise<PluginRuntimeProjectTarget> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime' || canonicalExecutionHostId(hostId) !== hostId) {
    throw new PluginHostCallError('invalid_params', 'hostId must be the value project.list gives')
  }
  if (!pairedHosts) {
    throw new PluginHostCallError('unavailable', 'paired Orca hosts are unavailable here')
  }
  const matches = pluginProjectListAnswer
    .parse(await call('repo.list', {}))
    .repos.filter((repo) => repo.id === projectId)
  if (matches.length > 1) {
    throw new PluginHostCallError('action_failed', 'two projects on this host have this id')
  }
  const [repo] = matches
  if (!repo) {
    throw new PluginHostCallError('action_failed', 'no project has this id')
  }
  return {
    id: repo.id,
    kind: repo.kind === 'folder' ? 'folder' : 'git',
    hostId: host.id,
    environmentId: host.environmentId
  }
}
