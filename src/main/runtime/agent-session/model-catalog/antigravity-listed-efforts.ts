import { isDeepStrictEqual } from 'node:util'
import { agentCopyBase } from '#shared/agent-launch/catalog/agent-copy-id'
import { findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { antigravityListedEfforts } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { savedChatAuthIsPersonal } from '../../../antigravity/chat/antigravity-chat-auth-method'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'

/** Usually already listed; a cold `agy models` takes a few seconds. */
const LISTING_WAIT_MS = 10_000

/** The efforts this host's Antigravity listing offers the requested model. Undefined leaves the
 *  built-in list in charge: another host runs the agent, or no settled listing arrived in time. */
export async function readAntigravityListedEfforts(
  runtime: OrcaRuntimeService,
  params: { agent?: string; model?: string; effort?: string; terminal?: string },
  resolveTarget: () => Promise<{ repo?: RuntimeRepoSelector; worktree?: string }>
): Promise<readonly string[] | undefined> {
  const { agent: selector, model, effort } = params
  const agent = selector && (agentCopyBase(selector) ?? selector)
  if (agent !== 'antigravity' || !model || !effort || params.terminal) {
    return undefined
  }
  try {
    const settings = runtime.parts.host.requireStore().getSettings()
    // A different command or account cannot borrow the host agent's listing.
    if (selector && selector !== agent) {
      const copy = findAgentCopy(settings, selector)
      if (
        !copy ||
        copy.command !== settings.agentCmdOverrides?.[agent] ||
        copy.args !== settings.agentDefaultArgs?.[agent] ||
        !isDeepStrictEqual(copy.env, settings.agentDefaultEnv?.[agent])
      ) {
        return undefined
      }
    }
    // Any other saved method lists a chat's own account, while a terminal worker runs agy's login.
    if (
      !savedChatAuthIsPersonal(settings.antigravityChatAuth) ||
      !(await runtime.parts.workers.startsOrchestrationAgentOnNativeHost(
        agent,
        await resolveTarget()
      ))
    ) {
      return undefined
    }
    const catalog = await runtime.parts.chatHost.structuredAgentModelCatalog()
    const waiting = { waitForListing: true, deadline: Date.now() + LISTING_WAIT_MS }
    const read = async (options: { savedOnly?: true; relist?: true } | typeof waiting) => {
      const listing = await catalog?.read({ agent, progress: false, ...options })
      return !listing ||
        listing.origin === 'unknown' ||
        listing.unavailable ||
        listing.listingInProgress ||
        listing.waitExpired
        ? undefined
        : antigravityListedEfforts(listing.models, model)
    }
    // An effort the built-in list accepts starts today without a listing, so it never waits for one.
    const needsListing = 'refusal' in checkAgentLaunchModelPreferences({ agent, model, effort })
    const listed = await read(needsListing ? waiting : { savedOnly: true })
    // Antigravity listings never expire, so an old one must not refuse a pair the account now has.
    return listed && !listed.includes(effort) ? await read({ ...waiting, relist: true }) : listed
  } catch {
    // The start itself reports a bad target; an unread listing only leaves the built-in list.
    return undefined
  }
}
