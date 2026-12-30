import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  normalizePendingRuntimeRepoRemovals,
  type PendingRuntimeRepoRemoval
} from '../../../../shared/remote-runtime/host-catalog/pending-runtime-repo-removal'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike,
  type RemoteRuntimeClientErrorLike
} from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import {
  SSH2_STARTUP_TIMEOUT_MESSAGE,
  SSH_NETWORK_LIKE_FAILURE_FRAGMENTS,
  SSH_TRANSIENT_ERRNO_CODES
} from '../../../../shared/remote-runtime/ssh/ssh-network-failure-vocabulary'
import { isIpcInvokeRejection } from '../../runtime/errors/ipc-error'

let pending: readonly PendingRuntimeRepoRemoval[] = []
// One chain per server: a replayed repo.rm and a re-add of the same project must never overlap.
const environmentChains = new Map<string, Promise<unknown>>()

// An SSH host that never answered the dial: the status probe keeps Node's errno as its code, while
// ipcMain.handle forwards only "Error invoking remote method '<channel>': Error: <reason>". The prefix
// limits prose matching to main's rethrown dial errors; answered RPCs always carry a server code.
const SSH_DIAL_ERRNO_CODES: ReadonlySet<string> = new Set([
  ...SSH_TRANSIENT_ERRNO_CODES,
  'ENOTFOUND'
])
const SSH_DIAL_ERRNO_TOKEN = new RegExp(`\\b(?:${[...SSH_DIAL_ERRNO_CODES].join('|')})\\b`)
const SSH_DIAL_FAILURE_FRAGMENTS = [
  ...SSH_NETWORK_LIKE_FAILURE_FRAGMENTS,
  SSH2_STARTUP_TIMEOUT_MESSAGE.toLowerCase()
]

function isSshDialFailure(error: RemoteRuntimeClientErrorLike): boolean {
  if (error.code !== undefined) {
    return SSH_DIAL_ERRNO_CODES.has(error.code)
  }
  if (!isIpcInvokeRejection(error.message)) {
    return false
  }
  const message = error.message.toLowerCase()
  return (
    SSH_DIAL_ERRNO_TOKEN.test(error.message) ||
    SSH_DIAL_FAILURE_FRAGMENTS.some((fragment) => message.includes(fragment))
  )
}

/** A transport failure, timeout or user disconnect proves nothing about the server's catalog, unlike a refusal. */
export function isRuntimeHostUnreachableError(error: unknown): boolean {
  if (hasRuntimeRpcErrorCode(error, 'repo_not_found')) {
    return false
  }
  const like = toRemoteRuntimeClientErrorLike(error)
  return (
    hasRuntimeRpcErrorCode(error, 'runtime_manually_disconnected') ||
    hasRuntimeRpcErrorCode(error, RUNTIME_IDLE_STOPPED_ERROR_CODE) ||
    isRecoverableRemoteRuntimeConnectionError(like) ||
    isSshDialFailure(like)
  )
}

export function seedPendingRuntimeRepoRemovals(value: unknown): void {
  pending = normalizePendingRuntimeRepoRemovals(value)
}

export function listPendingRuntimeRepoRemovals(
  environmentId: string
): readonly PendingRuntimeRepoRemoval[] {
  return pending.filter((entry) => entry.environmentId === environmentId)
}

function persist(): void {
  // Best effort: the in-memory record still fences this session when the profile cannot save.
  void Promise.resolve()
    .then(() => window.api.ui.set({ pendingRuntimeRepoRemovals: [...pending] }))
    .catch((error) => console.warn('[repos] failed to persist pending project removals', error))
}

export function recordPendingRuntimeRepoRemoval(environmentId: string, repoId: string): void {
  if (pending.some((entry) => entry.environmentId === environmentId && entry.repoId === repoId)) {
    return
  }
  pending = [...pending, { environmentId, repoId, requestedAt: Date.now() }]
  persist()
}

export function dropPendingRuntimeRepoRemovalsForEnvironment(environmentId: string): void {
  const next = pending.filter((entry) => entry.environmentId !== environmentId)
  if (next.length !== pending.length) {
    pending = next
    persist()
  }
}

export function clearPendingRuntimeRepoRemoval(environmentId: string, repoId: string): void {
  const next = pending.filter(
    (entry) => entry.environmentId !== environmentId || entry.repoId !== repoId
  )
  if (next.length !== pending.length) {
    pending = next
    persist()
  }
}

/** Catalog fence: a server that still lists a project this desktop removed must not bring it back. */
export function withoutPendingRuntimeRepoRemovals(
  repos: readonly Repo[],
  hostId: ExecutionHostId
): readonly Repo[] {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return repos
  }
  const removed = new Set(listPendingRuntimeRepoRemovals(host.environmentId).map((e) => e.repoId))
  if (removed.size === 0) {
    return repos
  }
  const kept = repos.filter((repo) => !removed.has(repo.id))
  return kept.length === repos.length ? repos : kept
}

/** Runs `operation` after every earlier replay or re-add for this server has settled. */
export function runExclusiveForRuntimeEnvironment<T>(
  environmentId: string,
  operation: () => Promise<T>
): Promise<T> {
  const previous = environmentChains.get(environmentId) ?? Promise.resolve()
  const run = previous.then(operation, operation)
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  environmentChains.set(environmentId, settled)
  void settled.then(() => {
    if (environmentChains.get(environmentId) === settled) {
      environmentChains.delete(environmentId)
    }
  })
  return run
}

/** Replays owed removals on a now-reachable server; a re-add queued on the same chain wins if it came first. */
export function replayPendingRuntimeRepoRemovals(
  environmentId: string,
  removeOnHost: (repoId: string) => Promise<unknown>,
  onRefused: (repoId: string, error: unknown) => void
): Promise<'settled' | 'unreachable'> {
  if (listPendingRuntimeRepoRemovals(environmentId).length === 0) {
    return Promise.resolve('settled')
  }
  return runExclusiveForRuntimeEnvironment(environmentId, async () => {
    for (const { repoId } of listPendingRuntimeRepoRemovals(environmentId)) {
      // Re-read: a re-add that ran first on this chain cleared the record.
      if (!listPendingRuntimeRepoRemovals(environmentId).some((e) => e.repoId === repoId)) {
        continue
      }
      try {
        await removeOnHost(repoId)
      } catch (error) {
        if (isRuntimeHostUnreachableError(error)) {
          return 'unreachable'
        }
        if (!hasRuntimeRpcErrorCode(error, 'repo_not_found')) {
          // The server kept it: let its catalog show the project again rather than hide it forever.
          clearPendingRuntimeRepoRemoval(environmentId, repoId)
          onRefused(repoId, error)
          continue
        }
      }
      clearPendingRuntimeRepoRemoval(environmentId, repoId)
    }
    return 'settled'
  })
}
