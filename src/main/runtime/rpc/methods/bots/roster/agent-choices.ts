// `bots.agentChoices`: the agents this host's New bot offers and the one it picks first, and those its
// + menu offers for a new chat, for a client that can't read this host's agent menu itself (a phone, a
// teammate's Orca). Same rows, filters and pick as the desktop's, from this host's own facts.
import type { AgentSessionAgentAvailability } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import {
  buildNewTabAgentMenuRows,
  chatProgramInstalled,
  type HostChatAnswer
} from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  botAgentChoices,
  hostNewChatAgents,
  botAgentsNotRunnable,
  newBotAgent,
  readyBotDefaultAgent,
  type BotNewChatAgent
} from '#shared/bots/settings/bot-agent-choices'
import type { BotAgent } from '#shared/bot-types'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import { BotAgentChoices } from '#shared/rpc-contract/bots-lifecycle-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { getActivePolicyRefreshState } from '../../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  detectAgentsOnHost,
  HOST_DEFAULT_AGENT_DETECTION
} from '../../../../../preflight/workspace-agent-detection'
import { structuredAgentChatPrograms } from '../../../../agent-session/launch/structured-agent-availability'
import { defineMethod } from '../../../core'
import { hostDetectionOptions } from '../../preflight/preflight'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

// The first health snapshot probes every agent; past this the answer goes out without it.
const AVAILABILITY_WAIT_MS = 10_000

function availabilitySnapshot(
  runtime: OrcaRuntimeService
): Promise<ReadonlyMap<string, AgentSessionAgentAvailability> | null> {
  return new Promise((resolve) => {
    let release: (() => void) | null = null
    let done = false
    const settle = (agents: ReadonlyMap<string, AgentSessionAgentAvailability> | null) => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      release?.()
      resolve(agents)
    }
    const timer = setTimeout(() => settle(null), AVAILABILITY_WAIT_MS)
    // An early snapshot lists the installed agents before their `--version` checks finish, so a
    // too-old CLI still reads as usable there; only a snapshot with every check settled answers.
    release = runtime.parts.chats.subscribeStructuredAgentAvailability((agents, publication) => {
      if (!publication?.versionsPending) {
        settle(new Map(agents.map((entry) => [entry.agent, entry])))
      }
    })
    // A snapshot already taken answers inside subscribe, before `release` was assigned.
    if (done) {
      release()
    }
  })
}

type OwnerChoices = Extract<RpcResultByMethod['bots.agentChoices'], { agents: string[] }>
type HostChoices = Pick<OwnerChoices, 'agents' | 'newChatAgents' | 'unavailable'>
type OfferChoices = OwnerChoices & Required<Pick<OwnerChoices, 'offer'>>

export type HostBotAgentChoices = {
  agents: BotAgent[]
  defaultAgent: BotAgent | undefined
  newChatAgents: BotNewChatAgent[]
  unavailable: ReturnType<typeof botAgentsNotRunnable>
}

export async function hostBotAgentChoices(
  runtime: OrcaRuntimeService
): Promise<HostBotAgentChoices> {
  const settings = runtime.parts.host.requireStore().getSettings()
  const [detected, roster] = await Promise.all<
    [Promise<readonly string[] | null>, ReturnType<typeof availabilitySnapshot>]
  >([
    detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, hostDetectionOptions(runtime)).catch(
      () => null
    ),
    availabilitySnapshot(runtime)
  ])
  const detectedIds = detected?.filter(isTuiAgent) ?? null
  // The roster is only rebuilt on a Refresh or settings change, so an agent uninstalled since still
  // reads as available there.
  const undetected = [...(roster?.values() ?? [])].flatMap(({ agent, chatProgram }) =>
    detected && !detected.includes(agent) && chatProgramInstalled(chatProgram ?? 'unknown')
      ? [agent]
      : []
  )
  const programsNow = undetected.length
    ? await structuredAgentChatPrograms(undetected, runtime.parts.host)
    : null
  // As the desktop's menu reads a host's published health: absent or refused can't chat there.
  const hostChatAnswer = (agent: string): HostChatAnswer => {
    if (!roster) {
      return 'not-yet-known'
    }
    const published = roster.get(agent)
    if (published?.state === 'refused' && published.reason === 'windows') {
      return 'windows'
    }
    if (published?.state === 'refused' && published.reason === 'too-old') {
      return 'too-old'
    }
    return !published || published.state === 'refused' ? 'not-on-host' : 'yes'
  }
  const chatAgents = [
    ...new Set([
      'claude',
      'codex',
      ...(roster?.keys() ?? []),
      ...Object.keys(settings.nativeChatProviders ?? {}).filter((agent) =>
        nativeChatPreferenceFor(settings, agent)
      )
    ])
  ].filter(isTuiAgent)
  const customChatAgents = (settings.customAcpAgents ?? []).map((entry) => ({
    agent: entry.id,
    displayName: entry.name
  }))
  const rows = buildNewTabAgentMenuRows({
    settings,
    detectedOnHost: detectedIds,
    chatAgents,
    customChatAgents,
    hostChatAnswer,
    chatProgram: (agent) => {
      const now = programsNow?.get(agent) ?? 'unknown'
      // A lookup that can't tell takes nothing back from the roster.
      return now === 'unknown' ? (roster?.get(agent)?.chatProgram ?? 'unknown') : now
    },
    offerAgentSetup: true,
    includeChatOnlyInstalled: true,
    hostPlatform: process.platform
  })
  const model = { state: 'settled' as const, rows, detection: { detectedIds } }
  const agents = botAgentChoices(model)
  return {
    agents,
    defaultAgent: newBotAgent(agents, readyBotDefaultAgent(model, settings.defaultTuiAgent)),
    newChatAgents: hostNewChatAgents(model),
    // Why each bot agent a card asks for can't run here as it is now, for that card; one New bot
    // only offers to install first counts as not installed. Older hosts omit it.
    unavailable: botAgentsNotRunnable(model)
  }
}

/** Whether this host's + menu offers a new chat on `agent` that can start: the one list a teammate's
 *  pick is held to. */
export async function hostOffersNewChatAgent(
  runtime: OrcaRuntimeService,
  agent: BotAgent
): Promise<boolean> {
  const { newChatAgents } = await hostBotAgentChoices(runtime)
  return newChatAgents.some((entry) => entry.agent === agent && !entry.unavailable)
}

export const BOT_AGENT_CHOICES_METHOD = defineMethod({
  name: 'bots.agentChoices',
  permission: 'workspace',
  share: SHARE_SCOPED,
  callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
  params: BotAgentChoices,
  handler: async ({ proposedName }, context) => {
    const share = botShareScopedView(context)?.['bots.agentChoices']
    if (share) {
      return share(await hostBotAgentChoices(context.runtime))
    }
    const { runtime } = context
    if (proposedName === undefined) {
      return hostBotAgentChoices(runtime) satisfies Promise<Required<HostChoices>>
    }
    const wanted = proposedName.toLowerCase()
    const offer = {
      botsEnabled: runtime.parts.bots.records.enabled(),
      nameTaken: runtime.parts.bots.records.list().some((bot) => bot.name.toLowerCase() === wanted),
      accountReady: getActivePolicyRefreshState() !== undefined
    }
    if (!offer.botsEnabled || offer.nameTaken || !offer.accountReady) {
      return { agents: [], offer } satisfies OfferChoices
    }
    return { ...(await hostBotAgentChoices(runtime)), offer } satisfies OfferChoices
  }
})
