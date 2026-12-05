// `bots.agentChoices`: the agents this host's New bot offers and picks first for remote clients
// (such as a phone), using the same rows and host facts as the desktop New bot menu.
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import {
  buildNewTabAgentMenuRows,
  type HostChatAnswer
} from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  botAgentChoices,
  botAgentsNotRunnable,
  newBotAgent,
  readyBotDefaultAgent,
  resolveDefaultBotAgentSetup
} from '../../../../shared/bots/bot-agent-choices'
import type { BotHomeMode } from '../../../../shared/bot-types'
import { nativeChatPreferenceFor } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { BotAgentChoices } from '../../../../shared/rpc-contract/bots-lifecycle-params'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  resolveBotCreateDefaults,
  type ResolvedBotCreateParams
} from '../../../bots/bot-new-record'
import { getActivePolicyRefreshState } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  detectAgentsOnHost,
  HOST_DEFAULT_AGENT_DETECTION
} from '../../../preflight/workspace-agent-detection'
import { defineMethod, InvalidArgumentError } from '../core'
import { hostDetectionOptions } from './preflight/preflight'

// The first health snapshot probes every agent; past this the answer goes out without it.
const AVAILABILITY_WAIT_MS = 10_000
const CREATE_AVAILABILITY_WAIT_MS = 2_500

function availabilitySnapshot(
  runtime: OrcaRuntimeService,
  waitMs = AVAILABILITY_WAIT_MS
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
    const timer = setTimeout(() => settle(null), waitMs)
    release = runtime.subscribeStructuredAgentAvailability((agents) =>
      settle(new Map(agents.map((entry) => [entry.agent, entry])))
    )
    // A snapshot already taken answers inside subscribe, before `release` was assigned.
    if (done) {
      release()
    }
  })
}

export async function hostBotAgentMenuModel(
  runtime: OrcaRuntimeService,
  waitMs = AVAILABILITY_WAIT_MS
) {
  const settings = runtime.requireStore().getSettings()
  const [detected, roster] = await Promise.all([
    detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, hostDetectionOptions(runtime)).catch(
      () => null
    ),
    availabilitySnapshot(runtime, waitMs)
  ])
  const detectedIds = detected?.filter(isTuiAgent) ?? null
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
  const rows = buildNewTabAgentMenuRows({
    settings,
    detectedOnHost: detectedIds,
    chatAgents,
    hostChatAnswer,
    chatProgram: (agent) => roster?.get(agent)?.chatProgram ?? 'unknown',
    offerAgentSetup: true,
    hostPlatform: process.platform
  })
  return {
    settings,
    model: { state: 'settled' as const, rows, detection: { detectedIds } }
  }
}

export async function resolveHostBotCreateParams(
  runtime: OrcaRuntimeService,
  input: BotCreateParams,
  options?: { fromShare?: boolean; offerDefaultHomeMode?: BotHomeMode }
): Promise<ResolvedBotCreateParams> {
  const hasHomeMode = input.homeMode !== undefined || options?.offerDefaultHomeMode !== undefined
  const needsHostModel = input.agent === undefined || !hasHomeMode
  const { settings, model } = needsHostModel
    ? await hostBotAgentMenuModel(runtime, CREATE_AVAILABILITY_WAIT_MS)
    : { settings: runtime.requireStore().getSettings(), model: undefined }
  try {
    return resolveBotCreateDefaults(input, settings, model, options)
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
  }
}

export async function hostBotAgentChoices(runtime: OrcaRuntimeService) {
  const { settings, model } = await hostBotAgentMenuModel(runtime)
  const defaultSetup = resolveDefaultBotAgentSetup(settings, model)
  const defaultAgent =
    defaultSetup.agent ??
    newBotAgent(
      botAgentChoices(model, undefined, true, defaultSetup.homeMode),
      readyBotDefaultAgent(model, settings.defaultTuiAgent, defaultSetup.homeMode)
    )
  return {
    agents: botAgentChoices(model),
    defaultAgent,
    defaultHomeMode: defaultSetup.homeMode,
    ...(defaultSetup.launch ? { defaultLaunch: defaultSetup.launch } : {}),
    ...(defaultSetup.permissionMode ? { defaultPermissionMode: defaultSetup.permissionMode } : {}),
    // Why each bot agent a card asks for can't run here as it is now, for that card; one New bot
    // only offers to install first counts as not installed. Older hosts omit it.
    unavailable: botAgentsNotRunnable(model)
  }
}

export const BOT_AGENT_CHOICES_METHOD = defineMethod({
  name: 'bots.agentChoices',
  permission: 'workspace',
  params: BotAgentChoices,
  handler: async ({ proposedName }, { runtime }) => {
    if (proposedName === undefined) {
      return hostBotAgentChoices(runtime)
    }
    const wanted = proposedName.toLowerCase()
    const offer = {
      botsEnabled: runtime.bots.enabled(),
      nameTaken: runtime.bots.list().some((bot) => bot.name.toLowerCase() === wanted),
      accountReady: getActivePolicyRefreshState() !== undefined
    }
    if (!offer.botsEnabled || offer.nameTaken || !offer.accountReady) {
      return { agents: [], offer }
    }
    return { ...(await hostBotAgentChoices(runtime)), offer }
  }
})
