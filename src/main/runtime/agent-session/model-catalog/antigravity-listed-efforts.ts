import { isDeepStrictEqual } from 'node:util'
import { agentCopyBase } from '#shared/agent-launch/catalog/agent-copy-id'
import { findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  antigravityListedEfforts,
  removeAntigravityEffortArgs
} from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { savedChatAuthIsPersonal } from '../../../antigravity/chat/antigravity-chat-auth-method'
import { readAntigravityConfiguredModel } from '../../../antigravity/orca-home/antigravity-cli-settings'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'

/** Usually already listed; a cold `agy models` takes a few seconds. */
const LISTING_WAIT_MS = 10_000

type ResolveTarget = () => Promise<{ repo?: RuntimeRepoSelector; worktree?: string }>

/** This host's catalog, when it lists the account and machine an Antigravity terminal would run on. */
async function terminalModelCatalog({ parts }: OrcaRuntimeService, resolveTarget: ResolveTarget) {
  // Any other saved method lists a chat's own account, while a terminal runs agy's login.
  return savedChatAuthIsPersonal(parts.host.requireStore().getSettings().antigravityChatAuth) &&
    (await parts.workers.startsOrchestrationAgentOnNativeHost('antigravity', await resolveTarget()))
    ? parts.chatHost.structuredAgentModelCatalog()
    : undefined
}

/** A timeout (null) and an inapplicable listing (undefined) both leave the built-in list in charge. */
export async function readAntigravityListedEfforts(
  runtime: OrcaRuntimeService,
  params: { agent?: string; model?: string; effort?: string; terminal?: string },
  resolveTarget: ResolveTarget
): Promise<readonly string[] | null | undefined> {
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
    const catalog = await terminalModelCatalog(runtime, resolveTarget)
    const waiting = { waitForListing: true, deadline: Date.now() + LISTING_WAIT_MS }
    const read = async (options: { savedOnly?: true; relist?: true } | typeof waiting) => {
      const listing = await catalog?.read({ agent, progress: false, ...options })
      if (listing?.waitExpired) {
        return ANTIGRAVITY_EFFORT_LEVELS.some((level) => level === effort) ? null : undefined
      }
      return !listing ||
        listing.origin === 'unknown' ||
        listing.unavailable ||
        listing.listingInProgress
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

/** The level agy's own settings name for `model`, which agy drops when launched with a bare
 *  `--model`. Undefined where the user set an effort in Orca or no saved listing offers the level. */
export async function readAntigravityConfiguredEffort(
  runtime: OrcaRuntimeService,
  model: string,
  resolveTarget: ResolveTarget
): Promise<{ effort: string; listedEfforts: readonly string[] } | undefined> {
  try {
    const settings = runtime.parts.host.requireStore().getSettings()
    const shell = resolveStartupShell(process.platform)
    if (
      settings.agentLaunchChoices?.antigravity?.options?.effort ||
      [settings.agentCmdOverrides?.antigravity, settings.agentDefaultArgs?.antigravity].some(
        (flags) => flags && removeAntigravityEffortArgs(flags, shell) !== flags
      )
    ) {
      return undefined
    }
    // Read now: a saved listing keeps the default it saw, however old.
    const configured = (
      await readAntigravityConfiguredModel({
        ...process.env,
        ...resolveTuiAgentLaunchEnv('antigravity', settings)
      })
    )?.toLowerCase()
    const catalog = configured && (await terminalModelCatalog(runtime, resolveTarget))
    const listing = catalog && (await catalog.prepareSaved({ agent: 'antigravity' }))
    if (!listing || listing.origin === 'unknown' || listing.unavailable) {
      return undefined
    }
    const row = listing.models.find(({ id }) => id === model)
    const listedEfforts = row && antigravityListedEfforts(listing.models, model)
    // agy saves its pick as a name, "Gemini Neon (XHigh)"; a hand-written id also works.
    const effort = listedEfforts?.find(
      (level) =>
        configured === `${row?.label} (${level})`.toLowerCase() ||
        configured === `${model}-${level}`.toLowerCase()
    )
    return effort && listedEfforts ? { effort, listedEfforts } : undefined
  } catch {
    // The start itself reports a bad target; without a level agy picks its own.
    return undefined
  }
}
