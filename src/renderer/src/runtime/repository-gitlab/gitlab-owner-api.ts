import { GITLAB_MERGE_RPC_TIMEOUT_MS } from '#shared/gitlab/gitlab-merge-rpc-timeout'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import {
  createRuntimeGitLabApi,
  RuntimeCapabilityMissingError,
  type GitLabApi
} from './runtime-gitlab-api'
import type { WebGitLabRuntimeMethod } from '@/web/preload-api/gitlab/web-gitlab-routes'
import { callRememberedRuntimeWrite } from '../rpc/calls/remembered-runtime-write'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import {
  runtimeEnvironmentCapabilityProof,
  type RuntimeCapabilityProof
} from '../rpc/compatibility/runtime-capability-proof'
import { captureRuntimeEnvironmentRequestRevision } from '../rpc/environment-revisions/runtime-environment-revision'
import {
  forgeCredentialTarget,
  type ForgeRepoSelector
} from '../source-control/forge/forge-credential-target'

// Why: job logs outlive main's 60s `glab` timeout so its classified error reaches the caller.
export const JOB_TRACE_TIMEOUT_MS = 65_000
const GITLAB_RPC_TIMEOUT_MS = 30_000
const SLOW_METHOD_TIMEOUT_MS: Partial<Record<WebGitLabRuntimeMethod, number>> = {
  'gitlab.jobTrace': JOB_TRACE_TIMEOUT_MS,
  'gitlab.mergeMR': GITLAB_MERGE_RPC_TIMEOUT_MS
}
// Posting again after a lost reply would show the comment twice.
const REMEMBERED_METHODS: ReadonlySet<string> = new Set<WebGitLabRuntimeMethod>([
  'gitlab.addIssueComment',
  'gitlab.addMRComment',
  'gitlab.addMRInlineComment'
])

// Why: a task source names the repo by its id on the server that published it.
function withSourceRepo(params: unknown, sourceRepoId: string | null): unknown {
  return sourceRepoId && params && typeof params === 'object' && 'repo' in params
    ? { ...params, repo: `id:${sourceRepoId}` }
    : params
}

/** Capability proofs shared by one caller-owned batch (one Tasks refresh); never kept past it. */
export type GitLabCapabilityChecks = Map<string, Promise<RuntimeCapabilityProof>>

function capabilityProof(
  environmentId: string,
  capability: RuntimeCapability,
  checks: GitLabCapabilityChecks | undefined
): Promise<RuntimeCapabilityProof> {
  // Keyed by pairing so a re-paired environment never reuses the previous pairing's answer.
  const pairing = captureRuntimeEnvironmentRequestRevision(environmentId) ?? ''
  const key = `${environmentId}\0${pairing}\0${capability}`
  const existing = checks?.get(key)
  if (existing) {
    return existing
  }
  const proof = runtimeEnvironmentCapabilityProof(environmentId, capability)
  checks?.set(key, proof)
  return proof
}

function runtimeGitLabApi(
  environmentId: string,
  sourceRepoId: string | null,
  capabilityChecks: GitLabCapabilityChecks | undefined
): GitLabApi {
  const target = { kind: 'environment', environmentId } as const
  return createRuntimeGitLabApi({
    call: async <Method extends WebGitLabRuntimeMethod>(
      method: Method,
      params?: unknown,
      options?: { requiredCapability?: RuntimeCapability }
    ): Promise<RpcResultByMethod[Method]> => {
      const timeoutMs = SLOW_METHOD_TIMEOUT_MS[method] ?? GITLAB_RPC_TIMEOUT_MS
      if (!options?.requiredCapability) {
        const hostParams = withSourceRepo(params, sourceRepoId)
        return REMEMBERED_METHODS.has(method) && typeof hostParams === 'object' && hostParams
          ? callRememberedRuntimeWrite<RpcResultByMethod[Method]>(target, method, hostParams, {
              timeoutMs
            })
          : callRuntimeRpc<RpcResultByMethod[Method]>(target, method, hostParams, { timeoutMs })
      }
      const proof = await capabilityProof(
        environmentId,
        options.requiredCapability,
        capabilityChecks
      )
      if (!proof.supported) {
        throw new RuntimeCapabilityMissingError()
      }
      // Served by the runtime and pairing that answered, never one that replaced them meanwhile.
      return callRuntimeRpc<RpcResultByMethod[Method]>(
        target,
        method,
        withSourceRepo(params, sourceRepoId),
        {
          timeoutMs,
          expectedEnvironmentPairingRevision: proof.pairingRevision,
          expectedEnvironmentRuntimeId: proof.runtimeId
        }
      )
    }
  })
}

/** The `gl` API on the machine that holds the repo's GitLab credentials. */
export function gitLabApiFor(
  selector: ForgeRepoSelector,
  { capabilityChecks }: { capabilityChecks?: GitLabCapabilityChecks } = {}
): GitLabApi {
  let target: ReturnType<typeof forgeCredentialTarget>
  try {
    target = forgeCredentialTarget(selector)
  } catch (error) {
    // Why: callers chain `.then`/`await`; an unknown owner must reject, not throw synchronously.
    return createRuntimeGitLabApi({
      call: () => Promise.reject(error)
    })
  }
  return target.kind === 'environment'
    ? runtimeGitLabApi(
        target.environmentId,
        selector.sourceContext?.repoId?.trim() || null,
        capabilityChecks
      )
    : window.api.gl
}
