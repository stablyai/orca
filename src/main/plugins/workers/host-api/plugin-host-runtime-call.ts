import type { PluginErrorCode } from '../../../../shared/plugins/frames/plugin-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { PluginHostCallError, PluginRuntimeCallError } from './plugin-host-call-scope'
import type { PluginHostRendererActions } from '../../view/plugin-host-renderer-actions'
import type { RpcContext } from '../../../runtime/rpc/core'
import { pluginWorkspaceRuntimeHost } from './plugin-wsl-host-workspace-id'
import {
  parseWorktreeCreatePartialData,
  WORKTREE_CREATE_PARTIAL_CODE
} from '#shared/new-workspace/worktree-create-partial'
import { PLUGIN_HOST_ID_MAX_LENGTH } from '#shared/plugins/workers/plugin-host-api-workspace-methods'

/** The runtime RPC the `orca` CLI calls, run in process; rejects with the runtime's error.
 *  `beforeEffect` runs right before the runtime acts, after its own waits; a throw refuses it.
 *  `plugin` names who the call acts for, which the runtime records where it keeps provenance. */
export type PluginRuntimeRpc = (
  method: string,
  params: unknown,
  options?: {
    signal?: AbortSignal
    beforeEffect?: () => void
    plugin?: Omit<NonNullable<RpcContext['plugin']>, 'assertActive'>
  }
) => Promise<unknown>

type Failure = [PluginErrorCode, string]
const NO_LIVE_TERMINAL: Failure = ['action_failed', 'no live terminal has this id']
const NO_WINDOW: Failure = ['unavailable', "Orca's window is not available"]

// Runtime refusals whose wording names Orca internals; a plugin gets a fixed message instead.
const RUNTIME_FAILURES: ReadonlyMap<string, Failure> = new Map([
  ['selector_not_found', ['action_failed', 'no workspace has this id']],
  [
    'selector_ambiguous',
    ['action_failed', 'two hosts have a workspace with this id; use the id workspace.list gives']
  ],
  ['repo_not_found', ['action_failed', 'no project has this id']],
  ['terminal_not_found', NO_LIVE_TERMINAL],
  ['terminal_handle_stale', NO_LIVE_TERMINAL],
  ['terminal_exited', NO_LIVE_TERMINAL],
  ['terminal_gone', NO_LIVE_TERMINAL],
  ['tab_not_found', NO_LIVE_TERMINAL],
  ['terminal_tab_pinned', ['conflict', "the terminal's tab is pinned; unpin it in Orca first"]],
  ['renderer_unavailable', NO_WINDOW],
  ['client_disconnected', ['unavailable', 'the host that owns this is not connected']],
  ['remote_runtime_unavailable', ['unavailable', 'the selected host is offline']],
  ['runtime_unavailable', ['unavailable', 'this Orca host cannot run workspace actions now']],
  ['runtime_manually_disconnected', ['unavailable', 'the selected host is offline']],
  ['runtime_retired', ['unavailable', 'the selected host is offline']],
  ['Automation not found.', ['action_failed', 'no automation has this id']]
])
const UNKNOWN_FAILURE: Failure = ['action_failed', 'Orca could not complete this action']

/**
 * A runtime refusal as the plugin sees it: a fixed message, never the runtime's wording, which
 * goes to the plugin's log as `detail`. Approval and cancellation refusals pass through.
 */
export function pluginRuntimeFailure(error: unknown): unknown {
  if (
    error instanceof PluginHostCallError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return error
  }
  const detail = errorMessage(error)
  // The runtime answers a code (`selector_not_found`); some refusals arrive as a bare message.
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  if (code === WORKTREE_CREATE_PARTIAL_CODE && error instanceof Error && 'data' in error) {
    const data = parseWorktreeCreatePartialData(error.data)
    if (data && data.worktreeId.length <= PLUGIN_HOST_ID_MAX_LENGTH) {
      return new PluginRuntimeWorktreeCreatePartialError(data, detail, { cause: error })
    }
  }
  const [failureCode, message] =
    (code && RUNTIME_FAILURES.get(code)) || RUNTIME_FAILURES.get(detail) || UNKNOWN_FAILURE
  return new PluginRuntimeCallError(failureCode, message, undefined, detail, { cause: error })
}

export class PluginRuntimeWorktreeCreatePartialError extends PluginRuntimeCallError {
  constructor(
    readonly partial: NonNullable<ReturnType<typeof parseWorktreeCreatePartialData>>,
    detail: string,
    options?: ErrorOptions
  ) {
    super('action_failed', 'Git timed out while creating the workspace', undefined, detail, options)
  }
}

export function pluginHostRenderer(services: PluginHostServices): PluginHostRendererActions {
  if (!services.renderer) {
    throw new PluginHostCallError('unavailable', 'only the Orca desktop app can do this')
  }
  return services.renderer
}

/** The runtime RPC, with its refusals mapped by `pluginRuntimeFailure`. */
export function pluginHostRpc(services: PluginHostServices): PluginRuntimeRpc {
  const call = services.runtimeRpc
  if (!call) {
    throw new PluginHostCallError('unavailable', 'this Orca host cannot run workspace actions')
  }
  return (method, params, options) =>
    call(method, params, options).catch((error: unknown) => {
      throw pluginRuntimeFailure(error)
    })
}

/** A runtime call that changes something: refused if the plugin lost approval, or its worker
 *  cancelled the call, at any point before the runtime acts. */
export function pluginHostEffect(
  ctx: PluginHostMethodContext,
  method: string,
  params: unknown,
  onAgentLaunchPublished?: NonNullable<RpcContext['plugin']>['onAgentLaunchPublished']
): Promise<unknown> {
  ctx.scope.assertActive()
  return pluginHostRpc(ctx.services)(method, params, {
    ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {}),
    beforeEffect: () => ctx.scope.assertActive(),
    plugin: {
      key: ctx.pluginId,
      name: ctx.scope.pluginName ?? ctx.pluginId,
      ...(onAgentLaunchPublished ? { onAgentLaunchPublished } : {})
    }
  })
}

/**
 * The selector a listed workspace id names. Ids carry their host (`identity:`, unique across
 * twins on two hosts) or are folder keys; a bare id from elsewhere is taken as an exact id.
 */
export function pluginWorkspaceSelector(workspaceId: string): string {
  if (pluginWorkspaceRuntimeHost(workspaceId)) {
    throw new PluginHostCallError(
      'invalid_params',
      'this workspace is on a WSL host; only workspace.open and editor.open take its id'
    )
  }
  return workspaceId.startsWith('identity:') ? workspaceId : `id:${workspaceId}`
}

/** Whether `error`, or an error it was caused by, is an instance of `type`. */
export function pluginRuntimeErrorIs(
  error: unknown,
  type: abstract new (...args: never[]) => Error
): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    const cause: unknown = current.cause
    if (current instanceof type) {
      return true
    }
    current = cause
  }
  return false
}
