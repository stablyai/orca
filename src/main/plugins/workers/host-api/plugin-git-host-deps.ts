import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { pluginHostRpc, type PluginRuntimeRpc } from './plugin-host-runtime-call'
import type { PluginGitHostDeps } from './plugin-git-host-router'

/**
 * What one `git.*` call runs: this process's runtime RPC, plus the relay when one is bound.
 * `rpc` replaces the in-process half for a write, whose refusals keep their user-facing wording.
 */
export function pluginGitHostDeps(
  ctx: PluginHostMethodContext,
  rpc: PluginRuntimeRpc = pluginHostRpc(ctx.services)
): PluginGitHostDeps {
  const relay = ctx.services.gitHostRelay ?? null
  return {
    callLocal: (method, params, signal) => rpc(method, params, signal ? { signal } : {}),
    ...(relay
      ? {
          resolvePairedWorktreeId: (environmentId: string, instanceId: string) =>
            relay.resolvePairedWorktreeId(environmentId, instanceId),
          callRuntimeEnvironment: (
            environmentId: string,
            method: string,
            params: unknown,
            signal?: AbortSignal,
            pairingRevision?: number,
            plugin?: { key: string; name: string }
          ) => {
            // Addressing the workspace waits on the pairing lookup; the approval can lapse
            // meanwhile, so the scope is checked again before the call leaves this machine.
            ctx.scope.assertActive()
            return relay.callRuntimeEnvironment(
              environmentId,
              method,
              params,
              signal,
              pairingRevision,
              plugin
            )
          }
        }
      : {})
  }
}
