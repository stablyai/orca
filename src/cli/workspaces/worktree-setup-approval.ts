import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { SetupDecision } from '#shared/worktree/create-types'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalSetupDecision } from './worktree-setup-decision-recovery'

export async function resolveCliSetupCreateFields(
  client: Pick<RuntimeClient, 'call'>,
  repoTarget: { repo: string; repoHostId?: string },
  flags: Map<string, string | boolean>,
  baseBranch?: string
): Promise<{
  runHooks: boolean
  setupDecision?: SetupDecision
  approvedSetupHash?: string
}> {
  const runHooks = flags.get('run-hooks') === true
  // Even a trusted setup script can run code supplied by the PR.
  const setupDecision =
    getOptionalSetupDecision(flags) ??
    (flags.get('checkout-pr') === true && !runHooks ? 'skip' : undefined)
  const base = { runHooks, ...(setupDecision ? { setupDecision } : {}) }
  if (setupDecision !== 'run' && !runHooks) {
    return base
  }
  try {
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
