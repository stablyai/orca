import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { STANDARD_SERVICE_TIER } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'

export async function assertCodexLaunchTier(
  runtime: OrcaRuntimeService,
  model: string,
  tier: string,
  worktree?: string
): Promise<void> {
  if (tier === STANDARD_SERVICE_TIER) {
    return
  }
  const workspacePath = worktree
    ? await runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(worktree)
    : undefined
  // Never substitute this computer's account for an SSH or WSL workspace.
  if (workspacePath === null) {
    return
  }
  const catalog = await runtime.parts.chatHost.structuredAgentModelCatalog()
  const listing = await catalog?.read({
    agent: 'codex',
    workspacePath,
    waitForListing: true,
    progress: false
  })
  if (
    !listing ||
    listing.origin === 'unknown' ||
    listing.listingInProgress ||
    listing.unavailable
  ) {
    return
  }
  const tiers = listing.models.find((row) => row.id === model)?.serviceTiers
  if (tiers && !tiers.some((choice) => choice.value === tier)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Codex model ${model} does not support service tier ${tier}. Use --service-tier ${[STANDARD_SERVICE_TIER, ...tiers.map((choice) => choice.value)].join(' or ')}.`
    )
  }
}
