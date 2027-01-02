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
import { matchListedModel } from '../../../native-chat/agent-model-catalog/listed-model-match'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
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

export type AntigravityLaunchListing = {
  /** Undefined when the host cannot tell whether the model is listed. */
  modelListed?: boolean
  /** A timeout (null) and an inapplicable listing (undefined) both leave the built-in list in charge. */
  listedEfforts?: readonly string[] | null
}

export function antigravityUnlistedModelMessage(model: string): string {
  return `Antigravity cannot launch model ${model} because the installed agy does not list it. Run \`agy models\` and choose a model ID it reports.`
}

export function antigravityLaunchModelIsListed(
  model: string,
  models: readonly AgentSessionModelOption[]
): boolean {
  return matchListedModel('antigravity', model, models) !== null
}

export async function readAntigravityLaunchListing(
  runtime: OrcaRuntimeService,
  params: { agent?: string; model?: string; effort?: string; terminal?: string },
  resolveTarget: ResolveTarget
): Promise<AntigravityLaunchListing> {
  const { agent, model, effort } = params
  if (agent !== 'antigravity' || !model || params.terminal) {
    return {}
  }
  try {
    const catalog = await terminalModelCatalog(runtime, resolveTarget)
    const waiting = { waitForListing: true, deadline: Date.now() + LISTING_WAIT_MS }
    const read = async (
      options: { savedOnly?: true; relist?: true } | typeof waiting
    ): Promise<AntigravityLaunchListing> => {
      const listing = await catalog?.read({ agent, progress: false, ...options })
      if (listing?.waitExpired) {
        return effort && ANTIGRAVITY_EFFORT_LEVELS.some((level) => level === effort)
          ? { listedEfforts: null }
          : {}
      }
      return !listing ||
        listing.origin === 'unknown' ||
        listing.unavailable ||
        listing.listingInProgress
        ? {}
        : {
            modelListed: antigravityLaunchModelIsListed(model, listing.models),
            ...(effort ? { listedEfforts: antigravityListedEfforts(listing.models, model) } : {})
          }
    }
    // An effort the built-in list accepts needs no listing unless the model itself is unconfirmed.
    const needsEffortListing = Boolean(
      effort && 'refusal' in checkAgentLaunchModelPreferences({ agent, model, effort })
    )
    const saved = await read({ savedOnly: true })
    const confirmed =
      saved.modelListed === true &&
      (!needsEffortListing || (effort !== undefined && saved.listedEfforts?.includes(effort)))
    // Antigravity listings never expire, so an old one must not refuse a pair the account now has.
    return confirmed ? saved : await read({ ...waiting, relist: true })
  } catch {
    // The start itself reports a bad target; an unread listing only leaves the built-in list.
    return {}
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
