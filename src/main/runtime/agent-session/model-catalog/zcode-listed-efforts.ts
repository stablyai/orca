import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import { isZcodeModelOptionId } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-zcode'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'

/** Usually already listed; a cold zcode probe starts a disposable app-server. */
const LISTING_WAIT_MS = 10_000

type ResolveTarget = () => Promise<{ repo?: RuntimeRepoSelector; worktree?: string }>

function usableListing(
  listing: AgentSessionModelCatalogResult | undefined
): Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }> | undefined {
  if (
    !listing ||
    listing.waitExpired ||
    listing.origin === 'unknown' ||
    listing.unavailable ||
    listing.listingInProgress ||
    !listing.models.length
  ) {
    return undefined
  }
  return listing
}

/** The efforts this host lists for a zcode model, so a chat starts at a level its model offers.
 *  Skips routes that will refuse the flags anyway (terminal, SSH/WSL, malformed id), model-only
 *  launches (so a stale saved snapshot cannot reject a newly added model), and inherited retries.
 *  Returns `[]` for a known-empty effort menu; `undefined` leaves the static fallback in charge. */
export async function readZcodeListedEfforts(
  runtime: OrcaRuntimeService,
  params: {
    agent?: string
    model?: string
    effort?: string
    terminal?: string
    inheritedLaunchPreferences?: boolean
  },
  resolveTarget: ResolveTarget,
  options?: { chatLineage?: boolean }
): Promise<readonly string[] | undefined> {
  const { agent, model, effort } = params
  if (
    agent !== 'zcode' ||
    !model ||
    !effort ||
    params.terminal ||
    params.inheritedLaunchPreferences ||
    !isZcodeModelOptionId(model)
  ) {
    return undefined
  }
  const chatMode =
    options?.chatLineage === true ||
    nativeChatPreferenceFor(runtime.parts.host.requireStore().getSettings(), 'zcode')
  if (!chatMode) {
    return undefined
  }
  let listing: Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }> | undefined
  try {
    if (
      !(await runtime.parts.workers.startsOrchestrationAgentOnNativeHost(
        'zcode',
        await resolveTarget()
      ))
    ) {
      return undefined
    }
    const catalog = await runtime.parts.chatHost.structuredAgentModelCatalog()
    const deadline = Date.now() + LISTING_WAIT_MS
    const read = async (relist?: true) =>
      usableListing(
        await catalog?.read({
          agent,
          progress: false,
          waitForListing: true,
          deadline,
          ...(relist ? { relist: true } : {})
        })
      )
    listing = await read()
    if (!listing) {
      return undefined
    }
    const initialRow = listing.models.find(({ id }) => id === model)
    const needsRelist =
      !initialRow ||
      (initialRow.effortsKnown !== false &&
        !initialRow.efforts.some(({ value }) => value === effort))
    if (needsRelist) {
      try {
        const refreshed = await read(true)
        if (refreshed) {
          listing = refreshed
        }
      } catch {
        // Retain the first usable listing when a forced relist fails or expires.
      }
    }
  } catch {
    // The start itself reports a bad host; an unread listing only leaves the built-in list.
    return undefined
  }
  const row = listing.models.find(({ id }) => id === model)
  if (!row) {
    throw new OrchestrationError(
      'invalid_argument',
      `Agent zcode does not list model ${model}. Listed models: ${listing.models.map(({ id }) => id).join(', ')}. Run orca agent models --agent zcode.`
    )
  }
  return row.effortsKnown === false ? undefined : row.efforts.map(({ value }) => value)
}
