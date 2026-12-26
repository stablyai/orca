import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import { pluginRuntimeFailure } from '../workers/host-api/plugin-host-runtime-call'
import type { PluginGitHostRelay } from '../workers/host-api/plugin-host-git-bindings'
import type { PairedWorktreeResolution } from '../../runtime/mobile-desktop-relay/paired-worktree-lookup'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

/** A git read of a paired server: long enough for a cold history walk, short enough to fail. */
export const PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS = 15_000

export type PluginGitHostRelayDeps = {
  userDataPath: string
  /**
   * The raw worktree id a paired server knows a row by, with the pairing revision its rows were
   * read under. Null when no row names this instance, which the route refuses rather than guesses;
   * a desktop that has not read the rows yet answers after one bounded refresh inside the
   * implementation.
   */
  resolvePairedWorktreeId(
    environmentId: string,
    instanceId: string
  ): Promise<PairedWorktreeResolution | null>
  /** `callRuntimeEnvironment`, injectable so a test can answer without a server. */
  callRuntimeEnvironment: (
    userDataPath: string,
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number,
    /** Pins the call to the pairing its rows were read under; the server refuses a stale one. */
    expectedPairingRevision?: number,
    envelope?: undefined,
    options?: { signal?: AbortSignal; responseTimeoutMs?: number },
    /**
     * The calling plugin's identity, forwarded verbatim. The transport's `RuntimeOrchestrationEnvelope`
     * and options carry no field for it yet; DP-54847 decides where it lands on the wire, so until
     * then the bottom call receives it but does not transmit it.
     */
    plugin?: { key: string; name: string }
  ) => Promise<RuntimeRpcResponse<unknown>>
}

/**
 * The real paired-server half of the read-only git route (plan DP-20261129-09 §6.3).
 *
 * A call runs the same runtime method on the server that owns the workspace and stops there: a
 * server this desktop cannot reach is refused, and nothing here ever runs git on this machine in
 * its place.
 */
export function createPluginGitHostRelay(deps: PluginGitHostRelayDeps): PluginGitHostRelay {
  return {
    resolvePairedWorktreeId: (environmentId, instanceId) =>
      deps.resolvePairedWorktreeId(environmentId, instanceId),
    async callRuntimeEnvironment(environmentId, method, params, signal, pairingRevision, plugin) {
      const response = await deps.callRuntimeEnvironment(
        deps.userDataPath,
        environmentId,
        method,
        params,
        PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
        pairingRevision,
        undefined,
        { ...(signal ? { signal } : {}), responseTimeoutMs: 60_000 },
        plugin
      )
      if (!response.ok) {
        if (method === 'worktree.scanGitRepos' && response.error.code === 'method_not_found') {
          throw new PluginHostCallError(
            'action_failed',
            'The paired server does not support worktree.scanGitRepos. Update Orca on that server.'
          )
        }
        // The server's wording names its own paths (a GITDIR error carries the checkout path);
        // map it like a local refusal so the plugin gets fixed text and the detail only reaches the log.
        throw pluginRuntimeFailure(
          Object.assign(new Error(response.error.message), { code: response.error.code })
        )
      }
      return response.result
    }
  }
}
