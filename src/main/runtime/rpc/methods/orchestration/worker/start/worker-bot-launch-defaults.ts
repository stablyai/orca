import type { Bot } from '../../../../../../../shared/bot-types'
import { botLaunchSeedOptions } from '../../../../../../../shared/bots/bot-launch'
import { botOfHomeWorkspace } from '../../../../../../../shared/bots/bot-homes'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../../../../orchestration/addressing/orchestration-caller-identity'

type BotLaunchRuntime = {
  bots?: { list(): readonly Pick<Bot, 'folderWorkspaceId' | 'agent' | 'launch'>[] }
  resolveOrchestrationAgentLauncher?: (selector: string) => string | undefined
}

/**
 * A bot's own launch model follows the workers it starts, the way it follows its chats. Without
 * this, a bot whose agent is cline and whose launch is cline-pass/... dispatches a bare
 * `cline --agent cline` worker that falls back to the free provider. An explicit --model always
 * wins; the model only follows when the worker runs the bot's own agent.
 *
 * `inheritedLaunchPreferences` lets a terminal-mode start drop the model with a warning instead
 * of refusing to start, matching how a retried worker carries its prior model.
 */
export function withBotLaunchDefaults<
  T extends {
    agent?: string
    model?: string
    effort?: string
    inheritedLaunchPreferences?: boolean
  }
>(runtime: BotLaunchRuntime, caller: OrchestrationEntryCaller | undefined, params: T): T {
  if (params.model || params.effort) {
    return params
  }
  const session = sessionCallerOf(caller)
  if (!session || !runtime.bots) {
    return params
  }
  const bot = botOfHomeWorkspace(runtime.bots.list(), session.workspaceId)
  const launch = botLaunchSeedOptions(bot?.launch)
  const model = launch?.model
  if (!bot || !model) {
    return params
  }
  const requestedAgent = params.agent
  const sameAgent =
    requestedAgent === bot.agent ||
    (requestedAgent !== undefined && resolveLauncher(runtime, requestedAgent) === bot.agent)
  if (!sameAgent) {
    return params
  }
  const effort = launch.effort
  return {
    ...params,
    model,
    ...(effort ? { effort } : {}),
    inheritedLaunchPreferences: true
  }
}

function resolveLauncher(runtime: BotLaunchRuntime, selector: string): string | undefined {
  try {
    return runtime.resolveOrchestrationAgentLauncher?.(selector)
  } catch {
    return undefined
  }
}
