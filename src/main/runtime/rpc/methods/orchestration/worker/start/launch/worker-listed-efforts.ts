import { checkAgentLaunchModelPreferences } from '../../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { antigravityListedEfforts } from '../../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { WorkerStartInput } from '../worker-start-input'

/** Usually already listed; a cold `agy models` takes a few seconds. */
const LISTING_WAIT_MS = 10_000

/** The efforts this host's Antigravity listing offers the requested model. Undefined leaves the
 *  built-in list in charge: another host runs the agent, or no settled listing arrived in time. */
export async function readWorkerListedEfforts(
  runtime: OrcaRuntimeService,
  params: Pick<WorkerStartInput, 'agent' | 'model' | 'effort' | 'terminal'>,
  resolveTarget: () => Promise<{ repo?: string; worktree?: string }>
): Promise<readonly string[] | undefined> {
  const { agent, model, effort } = params
  if (agent !== 'antigravity' || !model || !effort || params.terminal) {
    return undefined
  }
  try {
    if (!(await runtime.startsOrchestrationAgentOnNativeHost(agent, await resolveTarget()))) {
      return undefined
    }
    const catalog = await runtime.structuredAgentModelCatalog()
    // An effort the built-in list accepts starts today without a listing, so it never waits for one.
    const needsListing = 'refusal' in checkAgentLaunchModelPreferences({ agent, model, effort })
    const listing = await catalog?.read({
      agent,
      progress: false,
      ...(needsListing
        ? { waitForListing: true, deadline: Date.now() + LISTING_WAIT_MS }
        : { savedOnly: true })
    })
    return !listing ||
      listing.origin === 'unknown' ||
      listing.unavailable ||
      listing.listingInProgress ||
      listing.waitExpired
      ? undefined
      : antigravityListedEfforts(listing.models, model)
  } catch {
    // The start itself reports a bad target; an unread listing only leaves the built-in list.
    return undefined
  }
}
