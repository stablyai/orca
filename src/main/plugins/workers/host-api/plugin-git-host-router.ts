import { posix } from 'node:path'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginRuntimeFailure } from './plugin-host-runtime-call'
import type { PairedWorktreeResolution } from '../../../runtime/mobile-desktop-relay/paired-worktree-lookup'
import { GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY } from '../../../../shared/source-control/runtime/source-control-runtime-capabilities'

/**
 * Where one plugin `git.*` call runs (plan DP-20261129-09 §6.1 "single route").
 *
 * One entry for every host type: the workspace id says who owns the workspace, and this module
 * turns that into exactly one runtime method call — in this process for a local workspace, or
 * forwarded to the paired server for a `runtime:` one. A host this Orca cannot reach is refused;
 * nothing ever falls back to this machine.
 */

/** A workspace id this module understands: what `workspace.readContext` and `workspace.list` give. */
export type PluginWorkspaceAddress =
  | { kind: 'local'; selector: string }
  | {
      kind: 'runtime'
      environmentId: string
      selector: string
      /** Pins the forwarded call to the pairing its rows were read under, when known. */
      pairingRevision?: number
    }

export type PluginGitHostDeps = {
  /** A runtime method in this process (`pluginHostRpc`). */
  callLocal(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
  /**
   * The raw worktree id a paired server knows a workspace by, with the pairing revision its rows
   * were read under. Its rows carry the instance id the client-side identity was built from; the
   * server's own identity names it `local`, so the client identity is never forwarded as-is.
   * Asynchronous because a desktop that has not read the server's rows yet answers only after one
   * bounded refresh.
   */
  resolvePairedWorktreeId?(
    environmentId: string,
    instanceId: string
  ): Promise<PairedWorktreeResolution | null> | PairedWorktreeResolution | null
  /**
   * A runtime method on a paired server (`callRuntimeEnvironment`). The pairing revision, when
   * known, pins the call so a re-paired server refuses it instead of running it on a replacement.
   * The plugin identity is carried so the paired runtime can record who asked.
   */
  callRuntimeEnvironment?(
    environmentId: string,
    method: string,
    params: unknown,
    signal?: AbortSignal,
    pairingRevision?: number,
    plugin?: { key: string; name: string }
  ): Promise<unknown>
}

/** The identity key parts: `wt2:<encoded executionHostId>:<encoded instanceId>`. */
export function parseWorktreeIdentityKey(
  key: string
): { executionHostId: string; instanceId: string } | null {
  const parts = key.split(':')
  if (parts.length !== 3 || parts[0] !== 'wt2' || !parts[1] || !parts[2]) {
    return null
  }
  try {
    return {
      executionHostId: decodeURIComponent(parts[1]),
      instanceId: decodeURIComponent(parts[2])
    }
  } catch {
    return null
  }
}

/**
 * The host and selector one workspace id names.
 *
 * @throws PluginHostCallError `unavailable` when the workspace belongs to a host this Orca cannot
 *   read (an SSH target, a paired server without the instance id that addresses its rows), and
 *   `action_failed` for a folder workspace unless the caller opts into scanning it — a folder has
 *   no Git repository of its own, but `git.workspaceRepos` lists the repositories inside it.
 */
export async function resolveWorkspaceAddress(
  deps: PluginGitHostDeps,
  workspaceId: string,
  options: { allowFolderWorkspace?: boolean } = {}
): Promise<PluginWorkspaceAddress> {
  if (workspaceId.startsWith('folder:')) {
    if (!options.allowFolderWorkspace) {
      throw new PluginHostCallError(
        'action_failed',
        'this workspace is a folder, not a Git repository'
      )
    }
    // The runtime resolves `id:folder:<id>` to the folder row; only the repository scan asks this.
    return { kind: 'local', selector: `id:${workspaceId}` }
  }
  if (!workspaceId.startsWith('identity:')) {
    // A raw worktree id embeds its path and names a row of this machine's catalog only.
    return { kind: 'local', selector: `id:${workspaceId}` }
  }
  const identity = parseWorktreeIdentityKey(workspaceId.slice('identity:'.length))
  if (!identity) {
    throw new PluginHostCallError('invalid_params', 'workspaceId is not an identity key')
  }
  const hostId = identity.executionHostId
  if (hostId === 'local') {
    // This machine's rows take the identity selector as it is.
    return { kind: 'local', selector: `identity:${workspaceId.slice('identity:'.length)}` }
  }
  if (hostId.startsWith('runtime:')) {
    const environmentId = hostId.slice('runtime:'.length)
    const resolution =
      (await deps.resolvePairedWorktreeId?.(environmentId, identity.instanceId)) ?? null
    if (!resolution) {
      throw new PluginHostCallError(
        'unavailable',
        'this workspace belongs to a paired Orca server whose rows this Orca does not hold'
      )
    }
    return {
      kind: 'runtime',
      environmentId,
      selector: `id:${resolution.worktreeId}`,
      ...(resolution.pairingRevision !== undefined
        ? { pairingRevision: resolution.pairingRevision }
        : {})
    }
  }
  // An SSH target's Git runs inside that host's own Orca service; a client cannot dial it here.
  throw new PluginHostCallError(
    'unavailable',
    'this workspace lives on an SSH host that this Orca cannot read directly'
  )
}

/**
 * Whether `repo` is a workspace-root-relative path a plugin may name. The path must already be
 * normalised: readers strip it as a prefix from a workspace-relative file path, so `pkg/sub/` and
 * `pkg/sub` must not both pass as the same repository.
 */
export function isWorkspaceRelativeRepo(repo: string): boolean {
  if (repo === '') {
    return true
  }
  if (repo.startsWith('/') || /^[A-Za-z]:[\\/]/.test(repo) || repo.includes('\\')) {
    return false
  }
  // posix.normalize keeps a trailing slash, so compare against a slash-free copy too.
  const normalized = posix.normalize(repo).replace(/\/+$/, '')
  return normalized === repo && normalized !== '..' && !normalized.startsWith('../')
}

/**
 * The one dispatch point: address the workspace, then run `method` on its owner.
 *
 * `T` is the part of the runtime answer the caller reads; the plugin binding re-validates the
 * projected result against the method's own schema before it leaves, so nothing untyped escapes.
 *
 * @throws PluginHostCallError `invalid_params` for a path outside the workspace, `unavailable`
 *   when the owner cannot be reached, and the runtime's own refusal otherwise. Any other failure
 *   (resolving the paired worktree, forwarding) is mapped to a fixed message so the plugin never
 *   sees internal wording.
 */
export async function callGitOnWorkspace<T = unknown>(
  deps: PluginGitHostDeps,
  input: {
    workspaceId: string
    repo: string
    method: string
    /** Method params beyond the worktree selector. */
    params?: Record<string, unknown>
    /** The calling plugin's identity, forwarded with a paired call so its server can record who asked. */
    plugin?: { key: string; name: string }
    signal?: AbortSignal
    /** Accept a `folder:` workspace, for a method that scans its contents instead of reading a repo. */
    allowFolderWorkspace?: boolean
    /**
     * A write that must land in `repo` itself: a paired server without the repository-scoped
     * write capability would drop `repoPath` and act on the root repository instead, so it is
     * refused before any write is forwarded (DP-20261208-01 §6.3, DP-20261208-02 §6.3).
     */
    requireRepoPathSupport?: boolean
  }
): Promise<T> {
  try {
    if (!isWorkspaceRelativeRepo(input.repo)) {
      throw new PluginHostCallError('invalid_params', 'repo must be a path inside the workspace')
    }
    const address = await resolveWorkspaceAddress(deps, input.workspaceId, {
      // A folder workspace has no root repository of its own, but the repositories inside it are
      // exactly what `git.workspaceRepos` lists; a call that names one may address it.
      allowFolderWorkspace: input.allowFolderWorkspace === true || input.repo !== ''
    })
    // The worktree selector stays the workspace itself; `repoPath` names a repository inside it, so
    // the runtime never has to resolve a path that is not a registered workspace (REQ-001).
    const repoParams = input.repo === '' ? {} : { repoPath: input.repo }
    const params = { worktree: address.selector, ...repoParams, ...input.params }
    if (address.kind === 'local') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: T names the fields the caller reads; the binding re-validates the projected result against the method schema.
      return (await deps.callLocal(input.method, params, input.signal)) as T
    }
    if (!deps.callRuntimeEnvironment) {
      throw new PluginHostCallError('unavailable', 'this Orca cannot reach the paired server')
    }
    if (input.requireRepoPathSupport === true && input.repo !== '') {
      await assertPairedServerAcceptsRepoPath(deps, address.environmentId, input.signal)
      // The capability probe waits on the server; a checkout replaced at the same path meanwhile
      // would make the selector built before it name the replacement. Re-resolve and refuse a move.
      const confirmed = await resolveWorkspaceAddress(deps, input.workspaceId, {
        allowFolderWorkspace: input.allowFolderWorkspace === true || input.repo !== ''
      })
      if (
        confirmed.kind !== address.kind ||
        confirmed.selector !== address.selector ||
        (confirmed.kind === 'runtime' &&
          address.kind === 'runtime' &&
          (confirmed.environmentId !== address.environmentId ||
            confirmed.pairingRevision !== address.pairingRevision))
      ) {
        throw new PluginHostCallError(
          'action_failed',
          'the workspace changed while this call was prepared, so nothing was changed'
        )
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired server answers the same runtime method, so T describes it the same way.
    return (await deps.callRuntimeEnvironment(
      address.environmentId,
      input.method,
      params,
      input.signal,
      address.pairingRevision,
      input.plugin
    )) as T
  } catch (error) {
    throw pluginRuntimeFailure(error)
  }
}

/**
 * Refuses a repository-scoped write when the paired server does not advertise repository-scoped
 * writes: an older server strips the field and acts on the root repository instead, so a silent
 * wrong-repository write is worse than the refusal. The status read is not cached: a server can be
 * upgraded or re-paired mid-session, and the answer must describe it as it is now.
 */
async function assertPairedServerAcceptsRepoPath(
  deps: PluginGitHostDeps,
  environmentId: string,
  signal?: AbortSignal
): Promise<void> {
  if (!deps.callRuntimeEnvironment) {
    throw new PluginHostCallError('unavailable', 'this Orca cannot reach the paired server')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers the runtime's capability list, and only that field is read.
  const status = (await deps.callRuntimeEnvironment(environmentId, 'status.get', {}, signal)) as {
    capabilities?: readonly string[]
  } | null
  const capabilities = status?.capabilities ?? []
  if (!capabilities.includes(GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY)) {
    throw new PluginHostCallError(
      'action_failed',
      'The paired Orca server cannot write a nested repository (update the server), so nothing was changed.'
    )
  }
}
