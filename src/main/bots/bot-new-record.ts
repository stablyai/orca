// A new bot's record before its home exists: its id, defaults, and what an import made it from.
import { randomUUID } from 'node:crypto'
import {
  normalizeDisabledTuiAgents,
  TUI_AGENT_AUTO_PICK_ORDER
} from '../../shared/agent-launch/catalog/tui-agent-selection'
import { randomMascotAvatar } from '../../shared/bot-avatar'
import {
  isBotAgent,
  isBotNativeChatAgent,
  type Bot,
  type BotAgent,
  type BotHomeMode
} from '../../shared/bot-types'
import {
  botAgentChoices,
  newBotAgent,
  readyBotDefaultAgent,
  resolveBotAgentLaunchDefaults,
  resolveConfiguredBotHomeMode,
  resolveDefaultBotAgentSetup,
  type BotAgentMenuModel,
  type BotDefaultAgentSettings
} from '../../shared/bots/bot-agent-choices'
import type { BotImportedFrom } from '../../shared/bots/bot-import'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../shared/rpc-contract/bots-params'

export type ResolvedBotCreateParams = BotCreateParams & {
  agent: BotAgent
  homeMode: BotHomeMode
}

export function assertValidBotHomeModeAgent(homeMode: BotHomeMode, agent: BotAgent): void {
  if (homeMode === 'ui' && !isBotNativeChatAgent(agent)) {
    throw new Error(`${agent} supports CLI mode only and cannot open a UI Home chat.`)
  }
}

function pickFirstEnabledBotAgent(disabled: ReadonlySet<string>, homeMode?: BotHomeMode): BotAgent {
  return (
    TUI_AGENT_AUTO_PICK_ORDER.find(
      (agent): agent is BotAgent =>
        !disabled.has(agent) &&
        isBotAgent(agent) &&
        (homeMode !== 'ui' || isBotNativeChatAgent(agent))
    ) ?? 'claude'
  )
}

export function resolveBotCreateDefaults(
  input: BotCreateParams,
  settings: BotDefaultAgentSettings | null | undefined,
  model?: BotAgentMenuModel,
  options?: { fromShare?: boolean; offerDefaultHomeMode?: BotHomeMode }
): ResolvedBotCreateParams {
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const defaultSetup = resolveDefaultBotAgentSetup(settings, model)
  const effectiveHomeMode: BotHomeMode | undefined =
    input.homeMode ??
    (options?.offerDefaultHomeMode
      ? input.agent !== undefined && !isBotNativeChatAgent(input.agent)
        ? 'cli'
        : options.offerDefaultHomeMode
      : undefined)
  let homeMode: BotHomeMode
  let agent: BotAgent

  if (input.agent !== undefined && effectiveHomeMode !== undefined) {
    agent = input.agent
    homeMode = effectiveHomeMode
  } else if (input.agent !== undefined) {
    agent = input.agent
    homeMode = resolveConfiguredBotHomeMode(agent, settings, model)
  } else if (effectiveHomeMode !== undefined) {
    homeMode = effectiveHomeMode
    const modeChoices = model ? botAgentChoices(model, undefined, true, homeMode) : []
    const configuredDefault = settings?.defaultTuiAgent
    const optimisticAgent = resolveDefaultBotAgentSetup(settings).agent
    agent =
      (defaultSetup.homeMode === homeMode ? defaultSetup.agent : undefined) ??
      (model ? readyBotDefaultAgent(model, configuredDefault, homeMode) : undefined) ??
      (modeChoices.length > 0
        ? (newBotAgent(modeChoices, configuredDefault) ?? modeChoices[0])
        : undefined) ??
      (optimisticAgent && (homeMode === 'cli' || isBotNativeChatAgent(optimisticAgent))
        ? optimisticAgent
        : undefined) ??
      (configuredDefault &&
      isBotAgent(configuredDefault) &&
      !disabled.has(configuredDefault) &&
      (homeMode === 'cli' || isBotNativeChatAgent(configuredDefault))
        ? configuredDefault
        : undefined) ??
      pickFirstEnabledBotAgent(disabled, homeMode)
  } else {
    const modeChoices = model ? botAgentChoices(model, undefined, true, defaultSetup.homeMode) : []
    const fromChoices =
      defaultSetup.agent ??
      (modeChoices.length > 0
        ? (newBotAgent(
            modeChoices,
            readyBotDefaultAgent(model!, settings?.defaultTuiAgent, defaultSetup.homeMode)
          ) ?? modeChoices[0])
        : undefined)
    if (fromChoices) {
      agent = fromChoices
      homeMode =
        defaultSetup.homeMode === 'ui' && !isBotNativeChatAgent(agent)
          ? 'cli'
          : defaultSetup.homeMode
    } else {
      const optimistic = resolveDefaultBotAgentSetup(settings)
      agent = optimistic.agent ?? pickFirstEnabledBotAgent(disabled)
      homeMode = optimistic.agent
        ? optimistic.homeMode
        : resolveConfiguredBotHomeMode(agent, settings, model)
      if (homeMode === 'ui' && !isBotNativeChatAgent(agent)) {
        homeMode = 'cli'
      }
    }
  }

  assertValidBotHomeModeAgent(homeMode, agent)

  const launchDefaults = resolveBotAgentLaunchDefaults(agent, homeMode, settings)
  const matchesDefault = defaultSetup.agent === agent && defaultSetup.homeMode === homeMode
  const launch =
    input.launch ?? (matchesDefault ? defaultSetup.launch : undefined) ?? launchDefaults.launch
  const permissionMode =
    input.permissionMode ??
    (options?.fromShare
      ? 'ask'
      : ((matchesDefault ? defaultSetup.permissionMode : undefined) ??
        launchDefaults.permissionMode))

  return {
    ...input,
    agent,
    homeMode,
    ...(launch ? { launch } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

/** What a new bot keeps of the import it was made by; the reply itself goes in its home. */
function importedFrom({
  reply,
  ...from
}: NonNullable<BotCreateParams['importFrom']>): BotImportedFrom {
  return { ...from, ...(reply?.trim() ? { reply: true } : {}) }
}

export function newBotRecord(
  input: BotCreateParams,
  now: number,
  settings?: BotDefaultAgentSettings | null
): Omit<Bot, 'folder' | 'folderWorkspaceId'> {
  const resolved = resolveBotCreateDefaults(input, settings)
  return {
    id: randomUUID(),
    name: resolved.name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    homeMode: resolved.homeMode,
    agent: resolved.agent,
    ...(resolved.launch ? { launch: resolved.launch } : {}),
    ...(resolved.permissionMode ? { permissionMode: resolved.permissionMode } : {}),
    avatar: resolved.avatar === undefined ? randomMascotAvatar(null) : resolved.avatar,
    ...(resolved.avatarColor ? { avatarColor: resolved.avatarColor } : {}),
    ...(resolved.avatarOutfit ? { avatarOutfit: resolved.avatarOutfit } : {}),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    firstRun: true,
    ...(resolved.importFrom ? { importedFrom: importedFrom(resolved.importFrom) } : {}),
    linear: null,
    github: null,
    createdAt: now,
    updatedAt: now
  }
}
