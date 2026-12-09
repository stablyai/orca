import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { checkAgentLaunchModelPreferences } from '../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { toAgentLaunchPreferences } from '../../../../../../../shared/agent-launch/choices/agent-launch-preferences'
import type { AgentLaunchPreferences } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import { resolveAgentSessionOptionLaunch } from '../../../../../../../shared/agent-session/options/launch/agent-session-option-launch'
import {
  narrowStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { botOfHome } from '../../../../../../bots/bot-home-membership'
import { botWorkerLaunchSeedOptions } from '../../../../../../bots/bot-start-options'
import { supportedStructuredSeedOptions } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

type BotLaunchRuntime = Partial<
  Pick<OrcaRuntimeService, 'bots' | 'resolveOrchestrationAgentLauncher'>
>

export function assertBotWorkerLaunchOptionsCaller(
  caller: OrchestrationEntryCaller | undefined,
  params: { botWorkerLaunchOptions?: Readonly<Record<string, string>> }
): void {
  if (params.botWorkerLaunchOptions !== undefined && caller?.kind !== 'peer') {
    throw new OrchestrationError(
      'invalid_argument',
      'Only the paired Orca coordinating a Run forwards bot worker launch defaults. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

/**
 * Applies the originating bot's `workerLaunch` defaults when neither explicit `--model`/`--effort`
 * nor `--retry-of` supplied them, `--terminal` is absent, and the worker runs on the bot's agent.
 */
export function withBotWorkerLaunchDefaults<
  T extends {
    on?: string
    worktree?: string
    retryOf?: string
    terminal?: string
    agent?: string
    model?: string
    effort?: string
    inheritedLaunchPreferences?: boolean
    botWorkerLaunchOptions?: Record<string, string>
  }
>(
  runtime: BotLaunchRuntime,
  caller: OrchestrationEntryCaller | undefined,
  params: T
): Omit<T, 'botWorkerLaunchOptions'> & { botWorkerLaunchOptions?: Record<string, string> } {
  if (params.terminal || params.inheritedLaunchPreferences) {
    if (params.botWorkerLaunchOptions === undefined) {
      return params
    }
    const { botWorkerLaunchOptions: _dropped, ...withoutBotOptions } = params
    return withoutBotOptions
  }
  // Remote retries resolve prior model/effort on the owning server; forwarding bot defaults would override them.
  if (params.model !== undefined || params.effort !== undefined || (params.on && params.retryOf)) {
    return params
  }
  const bot = botOfHome(runtime.bots, sessionCallerOf(caller))
  if (!bot?.workerLaunch) {
    return params
  }
  const workerAgent = resolveBotMatchingAgent(runtime, Boolean(params.on), params.agent, bot.agent)
  if (
    !workerAgent ||
    !getAgentSessionOptionLaunchCatalog(workerAgent)?.supportsWorkerLaunchPreferences
  ) {
    return params
  }
  const seed = botWorkerLaunchSeedOptions(bot, workerAgent)
  if (!seed) {
    return params
  }
  const createsWorktree = params.worktree === 'new-top-level' || params.worktree === 'new-child'
  const cliPreferences = cliCompatibleBotLaunchPreferences(workerAgent, seed, createsWorktree)
  const { botWorkerLaunchOptions: _existing, ...rest } = params
  if (!cliPreferences && seed.model !== undefined) {
    return rest
  }
  return {
    ...rest,
    ...(cliPreferences?.model !== undefined ? { model: cliPreferences.model } : {}),
    ...(cliPreferences?.effort !== undefined ? { effort: cliPreferences.effort } : {}),
    botWorkerLaunchOptions: seed
  }
}

/** Merge bot defaults and launch preferences for structured worker session seeding. */
export function resolveWorkerStructuredSeedOptions(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  agent: TuiAgent,
  launchPreferences: AgentLaunchPreferences | undefined,
  botWorkerLaunchOptions: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const seedInput =
    launchPreferences || !botWorkerLaunchOptions?.model
      ? { ...botWorkerLaunchOptions, ...launchPreferences }
      : undefined
  const requested = narrowStructuredLaunchSeedOptions(seedInput)
  const filtered = requested
    ? supportedStructuredSeedOptions(
        agent,
        requested.model
          ? structuredLaunchModelSeedOptions(runtime.requireStore().getSettings(), agent, {
              ...requested,
              model: requested.model
            })
          : requested
      )
    : undefined
  return filtered && Object.keys(filtered).length > 0 ? filtered : undefined
}

/** Merge effort-only bot defaults into terminal launch preferences without overriding explicit or retry picks. */
export function resolveWorkerTerminalLaunchPreferences(
  agent: TuiAgent,
  launchPreferences: AgentLaunchPreferences | undefined,
  botWorkerLaunchOptions: Readonly<Record<string, string>> | undefined
): AgentLaunchPreferences | undefined {
  if (launchPreferences) {
    return launchPreferences
  }
  if (!botWorkerLaunchOptions || botWorkerLaunchOptions.model !== undefined) {
    return undefined
  }
  const candidate = toAgentLaunchPreferences(botWorkerLaunchOptions, agent)
  if (!candidate?.effort) {
    return undefined
  }
  const resolved = resolveAgentSessionOptionLaunch(agent, { effort: candidate.effort }, [], false)
  return resolved.appliedValues.effort === candidate.effort
    ? { effort: candidate.effort }
    : undefined
}

function cliCompatibleBotLaunchPreferences(
  agent: TuiAgent,
  seed: Readonly<Record<string, string>>,
  createsWorktree: boolean
): AgentLaunchPreferences | undefined {
  if (seed.model === undefined) {
    return undefined
  }
  if (seed.effort !== undefined) {
    const withEffort = checkAgentLaunchModelPreferences({
      agent,
      openCodeModelLaunchSupported: true,
      createsWorktree,
      model: seed.model,
      effort: seed.effort
    })
    if ('preferences' in withEffort) {
      return withEffort.preferences
    }
  }
  const modelOnly = checkAgentLaunchModelPreferences({
    agent,
    openCodeModelLaunchSupported: true,
    createsWorktree,
    model: seed.model
  })
  return 'preferences' in modelOnly ? modelOnly.preferences : undefined
}

function resolveBotMatchingAgent(
  runtime: BotLaunchRuntime,
  remoteServer: boolean,
  workerAgent: string | undefined,
  botAgent: string
): TuiAgent | undefined {
  if (!workerAgent) {
    return undefined
  }
  if (workerAgent === botAgent) {
    return isTuiAgent(botAgent) ? botAgent : undefined
  }
  if (remoteServer || isTuiAgent(workerAgent)) {
    return undefined
  }
  try {
    const resolved = runtime.resolveOrchestrationAgentLauncher?.(workerAgent)
    return resolved === botAgent && isTuiAgent(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}
