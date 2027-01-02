import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import type { SetupDecision } from '#shared/worktree/create-types'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalSetupDecision } from './worktree-setup-decision-recovery'
import { withWorktreeCreateChecks } from './worktree-create-capabilities'

export async function resolveCliSetupCreateFields(
  client: Pick<RuntimeClient, 'call'>,
  repoTarget: { repo: string; repoHostId?: string },
  flags: Map<string, string | boolean>,
  source?: string | { prNumber: number }
): Promise<{
  runHooks: boolean
  setupDecision?: SetupDecision
  approvedSetupHash?: string
}> {
  const runHooks = flags.get('run-hooks') === true
  // Even a trusted setup script can run code supplied by the PR.
  const setupDecision =
    getOptionalSetupDecision(flags) ??
    (typeof source === 'object' && !runHooks ? 'skip' : undefined)
  const base = { runHooks, ...(setupDecision ? { setupDecision } : {}) }
  if (setupDecision !== 'run' && !runHooks) {
    return base
  }
  try {
    let baseBranch: string | undefined
    if (typeof source === 'object') {
      // A replay-only create cannot run setup. For a new create approve only the
      // observed setup content. The host rechecks it against the actual checkout.
      if (flags.has('retry-request')) {
        return base
      }
      const params = {
        repo: repoTarget.repo,
        prNumber: source.prNumber,
        // A recorded launch can replay without starting the distro.
        wakeWslDistro: !flags.has('retry-launch')
      }
      const { result } = await client.call(
        'worktree.resolvePrBase',
        params,
        withWorktreeCreateChecks({ checkoutPr: true }, params)
      )
      if (
        'error' in result ||
        !normalizePRCheckHeadSha(result.headSha) ||
        result.headSha !== result.baseBranch
      ) {
        return base
      }
      baseBranch = result.headSha
    } else {
      baseBranch = source
    }
    const response = await client.call<RpcResultByMethod['repo.hooks']>('repo.hooks', {
      repo: repoTarget.repo,
      ...(repoTarget.repoHostId ? { repoHostId: repoTarget.repoHostId } : {}),
      createSource: { kind: 'base', ...(baseBranch ? { baseBranch } : {}) }
    })
    const contentHash = response.result?.setupTrust?.contentHash
    return contentHash ? { ...base, approvedSetupHash: contentHash } : base
  } catch {
    // Older hosts or unavailable hook reads fall back to host-side trust checks.
    return base
  }
}
