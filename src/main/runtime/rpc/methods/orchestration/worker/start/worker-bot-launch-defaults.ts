import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { botOfHome } from '../../../../../../bots/bot-home-membership'
import { botWorkerLaunchSeedOptions } from '../../../../../../bots/bot-start-options'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

type BotLaunchRuntime = Partial<
  Pick<OrcaRuntimeService, 'bots' | 'resolveOrchestrationAgentLauncher'>
>

/**
 * Applies the originating bot's `workerLaunch` defaults when neither explicit `--model`/`--effort`
 * nor `--retry-of` supplied them, `--terminal` is absent, and the worker runs on the bot's agent.
 */
export function withBotWorkerLaunchDefaults<
  T extends {
    on?: string
    terminal?: string
    agent?: string
    model?: string
    effort?: string
    botWorkerLaunchOptions?: Readonly<Record<string, string>>
  }
>(
  runtime: BotLaunchRuntime,
  caller: OrchestrationEntryCaller | undefined,
  params: T
): T & { botWorkerLaunchOptions?: Readonly<Record<string, string>> } {
  if (params.terminal || params.model !== undefined || params.effort !== undefined) {
    return params
  }
  const bot = botOfHome(runtime.bots, sessionCallerOf(caller))
  if (!bot?.workerLaunch) {
    return params
  }
  const workerAgent = resolveBotMatchingAgent(runtime, Boolean(params.on), params.agent, bot.agent)
  const seed = botWorkerLaunchSeedOptions(bot, workerAgent)
  if (!seed) {
    return params
  }
  return {
    ...params,
    ...(seed.model !== undefined ? { model: seed.model } : {}),
    ...(seed.model !== undefined && seed.effort !== undefined ? { effort: seed.effort } : {}),
    botWorkerLaunchOptions: seed
  }
}

function resolveBotMatchingAgent(
  runtime: BotLaunchRuntime,
  remoteServer: boolean,
  workerAgent: string | undefined,
  botAgent: string
): string | undefined {
  if (!workerAgent) {
    return undefined
  }
  if (workerAgent === botAgent) {
    return botAgent
  }
  if (remoteServer || isTuiAgent(workerAgent)) {
    return undefined
  }
  try {
    return runtime.resolveOrchestrationAgentLauncher?.(workerAgent)
  } catch {
    return undefined
  }
}
