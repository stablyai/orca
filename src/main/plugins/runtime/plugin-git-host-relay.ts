import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import { pluginRuntimeFailure } from '../workers/host-api/plugin-host-runtime-call'
import type { PluginGitHostRelay } from '../workers/host-api/plugin-host-git-bindings'
import type { PairedWorktreeResolution } from '../../runtime/mobile-desktop-relay/paired-worktree-lookup'
import { BRANCH_SWITCH_REFUSED_CODE } from '../../../shared/git/branch-switch-target'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../text-generation/execution/source-control-generation-limits'

/** A git read of a paired server: long enough for a cold history walk, short enough to fail. */
export const PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS = 15_000
/** A git write of a paired server: a fetch or pull may transfer a repository's worth of objects. */
export const PLUGIN_GIT_HOST_RELAY_WRITE_TIMEOUT_MS = 120_000

/** The methods that change the repository; they wait as long as a write, not as a read. */
export const PLUGIN_GIT_WRITE_METHODS: ReadonlySet<string> = new Set([
  'git.fetch',
  'git.pull',
  'git.createBranch',
  'git.switchBranch',
  // The plugin file writes reach the runtime by its bulk names (DP-20261208-01 REQ-007): a stage or
  // discard of a large tree pays a write's worth of index work, not a read's.
  'git.bulkStage',
  'git.bulkUnstage',
  'git.bulkDiscard',
  // A commit pays its hooks and GPG signing, which outlast any read.
  'git.commit'
])

/** The methods that run the owner's AI agent; a paired call waits the generation budget, not a read's. */
export const PLUGIN_GIT_GENERATION_METHODS: ReadonlySet<string> = new Set([
  'git.generateCommitMessage'
])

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
    options?: { signal?: AbortSignal },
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
        PLUGIN_GIT_WRITE_METHODS.has(method)
          ? PLUGIN_GIT_HOST_RELAY_WRITE_TIMEOUT_MS
          : PLUGIN_GIT_GENERATION_METHODS.has(method)
            ? SOURCE_CONTROL_GENERATION_TIMEOUT_MS
            : PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
        pairingRevision,
        undefined,
        signal ? { signal } : {},
        plugin
      )
      if (!response.ok) {
        // A branch refusal keeps the wording the person who asked must see; every other failure
        // takes the same projection as a local runtime error, so its message (which can name the
        // server's own paths) stays in the log.
        if (response.error.code === BRANCH_SWITCH_REFUSED_CODE) {
          throw new PluginHostCallError('action_failed', response.error.message)
        }
        throw pluginRuntimeFailure(serverFailure(response.error.code, response.error.message))
      }
      return response.result
    }
  }
}

/** The server's failure in the shape the local projection reads: its code decides, not its wording. */
function serverFailure(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}
