import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'

/** Untagged calls (older phones) that store the tracker account: they must not move hosts when the relay flips.
 *  Newer phones tag these with the host they bound when setup started. */
const ACCOUNT_SETUP_METHODS: readonly string[] = [
  'jira.connect',
  'linear.connect',
  'linear.selectWorkspace'
]

// Structural, not RpcRequest: the CLI typecheck reaches this file, and core.ts would pull in all of main.
type TrackerCall = { method: string; params?: unknown; executionHost?: unknown }

/** The method whose host this call must reach: asking for a write's answer follows the write. */
function followedMethod({ method, params }: TrackerCall): unknown {
  return method === 'clientWrite.answer' &&
    typeof params === 'object' &&
    params !== null &&
    'method' in params
    ? params.method
    : method
}

/** Linear and Jira have no workspace; untagged phone calls use the desktop's "New projects open on" host, as its Tasks page does. */
export function isUntaggedTrackerCall(request: TrackerCall): boolean {
  const followed = followedMethod(request)
  return (
    request.executionHost === undefined &&
    typeof followed === 'string' &&
    MOBILE_RPC_METHOD_ROUTES.get(followed) === 'default-scope-host'
  )
}

/**
 * Sends the call to the desktop's default server when a phone can reach it there now. Otherwise this
 * desktop answers, as before: an old, offline or sleeping server must not stall or wake for Tasks.
 * Account setup always follows the default server, so a typed API key is never stored on another host
 * when the relay is not ready; it fails instead.
 */
export async function withDefaultScopeServer<Request extends TrackerCall>(
  request: Request,
  runtimeHost: { getClientDefaultScopeHost: () => ExecutionHostId },
  relayHosts: { relayReady: (hostId: ExecutionHostId) => Promise<boolean> } | null
): Promise<Request> {
  const host = runtimeHost.getClientDefaultScopeHost()
  if (!host.startsWith('runtime:')) {
    return request
  }
  if (!ACCOUNT_SETUP_METHODS.includes(request.method) && !(await relayHosts?.relayReady(host))) {
    return request
  }
  return { ...request, executionHost: host }
}
