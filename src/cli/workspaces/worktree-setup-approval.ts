import type { SetupDecision } from '../../shared/worktree/create-types'
import { getOptionalSetupDecision } from './worktree-setup-decision-recovery'

type HooksRpcClient = {
  call<T>(method: string, params?: Record<string, unknown>): Promise<{ result: T }>
}

type RepoHooksResult = {
  setupTrust?: { contentHash?: string } | null
}

export async function resolveCliSetupCreateFields(
  client: HooksRpcClient,
  repoTarget: { repo: string; repoHostId?: string },
  flags: Map<string, string | boolean>,
  baseBranch?: string
): Promise<{
  runHooks: boolean
  setupDecision?: SetupDecision
  approvedSetupHash?: string
}> {
  const setupDecision = getOptionalSetupDecision(flags)
  const runHooks = flags.get('run-hooks') === true
  const base = { runHooks, ...(setupDecision ? { setupDecision } : {}) }
  if (setupDecision !== 'run' && !runHooks) {
    return base
  }
  try {
    const response = await client.call<RepoHooksResult>('repo.hooks', {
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
