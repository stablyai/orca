import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import {
  forgeCredentialTarget,
  type ForgeRepoSelector
} from '../source-control/forge/forge-credential-target'
import type { GiteaApi } from './gitea-api'
import type { GiteaRpcMethod } from './gitea-rpc-methods'
import { createRuntimeGiteaApi } from './runtime-gitea-api'

const GITEA_RPC_TIMEOUT_MS = 30_000

// A task source names the repo by its id on the server that published it.
function withSourceRepo(params: unknown, sourceRepoId: string | null): unknown {
  return sourceRepoId && params && typeof params === 'object' && 'repo' in params
    ? { ...params, repo: `id:${sourceRepoId}` }
    : params
}

function giteaApiAt(target: RuntimeClientTarget, sourceRepoId: string | null): GiteaApi {
  return createRuntimeGiteaApi(
    async <Result>(method: GiteaRpcMethod, params?: unknown): Promise<Result> =>
      callRuntimeRpc<Result>(target, method, withSourceRepo(params, sourceRepoId), {
        timeoutMs: GITEA_RPC_TIMEOUT_MS
      })
  )
}

/** This client's own runtime, which keeps the saved servers: the desktop, or a web client's server. */
export const ownGiteaApi = giteaApiAt({ kind: 'local' }, null)

/** The Gitea API on the machine that holds the repo and its Gitea credentials. */
export function giteaApiFor(selector: ForgeRepoSelector): GiteaApi {
  let target: RuntimeClientTarget
  try {
    target = forgeCredentialTarget(selector)
  } catch (error) {
    // Callers chain `.then`/`await`; an unknown owner must reject, not throw synchronously.
    return createRuntimeGiteaApi(() => Promise.reject(error))
  }
  const { sourceContext } = selector
  return giteaApiAt(
    target,
    (sourceContext?.provider === 'gitea' && sourceContext.repoId?.trim()) || null
  )
}
