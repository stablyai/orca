import * as z from 'zod'
import { isMobileGitUnavailableReply } from '../../source-control/changes/mobile-git-status'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

// The host's git.checkIgnored cap per call.
export const MAX_IGNORED_QUERY_PATHS = 2000

type IgnoredPathsRequest = {
  paths: string[]
  resolve: (ignored: string[]) => void
  reject: (error: unknown) => void
}

// Desktops before mobile could ask refuse it; the tree then shows no ignored dimming.
const gitCheckIgnoredRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.check-ignored-or-skip',
    method: 'git.checkIgnored',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('ignored-paths', z.array(z.string()))
  })
)

const queuedByClient = new WeakMap<UnvalidatedRpcRequestPort, Map<string, IgnoredPathsRequest[]>>()

/** Ignored paths among `paths` (at most MAX_IGNORED_QUERY_PATHS); requests made in one tick share host calls. */
export function requestIgnoredPaths(
  client: UnvalidatedRpcRequestPort,
  worktree: string,
  paths: string[]
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const queued = queuedByClient.get(client) ?? new Map<string, IgnoredPathsRequest[]>()
    queuedByClient.set(client, queued)
    const requests = queued.get(worktree)
    if (requests) {
      requests.push({ paths, resolve, reject })
      return
    }
    queued.set(worktree, [{ paths, resolve, reject }])
    queueMicrotask(() => {
      const ready = queued.get(worktree) ?? []
      queued.delete(worktree)
      for (const batch of batchesWithinCap(ready)) {
        void settleBatch(client, worktree, batch)
      }
    })
  })
}

function batchesWithinCap(requests: IgnoredPathsRequest[]): IgnoredPathsRequest[][] {
  const batches: IgnoredPathsRequest[][] = []
  let batch: IgnoredPathsRequest[] = []
  let size = 0
  for (const request of requests) {
    if (batch.length > 0 && size + request.paths.length > MAX_IGNORED_QUERY_PATHS) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(request)
    size += request.paths.length
  }
  return batch.length > 0 ? [...batches, batch] : batches
}

async function settleBatch(
  client: UnvalidatedRpcRequestPort,
  worktree: string,
  batch: IgnoredPathsRequest[]
): Promise<void> {
  try {
    const outcome = await gitCheckIgnoredRead.request(client, {
      worktree,
      paths: batch.flatMap((request) => request.paths)
    })
    const reply = gitCheckIgnoredRead.interpret(outcome)
    // Older desktops without git.checkIgnored return method_not_found; transient failures must retry, not cache [].
    if (reply.accepted || isMobileGitUnavailableReply(outcome)) {
      const ignored = new Set(reply.accepted ? reply.value : [])
      for (const request of batch) {
        request.resolve(request.paths.filter((path) => ignored.has(path)))
      }
      return
    }
    // Older desktops refuse a whole call for one path below a symlink, so only that folder may lose its answer.
    if (batch.length > 1) {
      for (const request of batch) {
        void settleBatch(client, worktree, [request])
      }
      return
    }
    throw new Error(
      outcome.ok
        ? 'Invalid git.checkIgnored reply'
        : outcome.error.message || 'git.checkIgnored failed'
    )
  } catch (error) {
    for (const request of batch) {
      request.reject(error)
    }
  }
}
