import type { AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import type { Bot } from '#shared/bot-types'
import { botCopyName } from '@/components/bots/core/bot-agent-copy'
import { botSettingsModelLabel } from '@/components/settings/bots/bot-settings-model-label'

export function botRunsOn(
  bot: Pick<Bot, 'agent' | 'launch' | 'agentCopy' | 'hostId'>,
  copies: AgentCopySettings['agentCopies'],
  baseLabel: (agent: string) => string
) {
  const model = botSettingsModelLabel(bot.agent, undefined, bot.launch?.model)?.label
  return {
    runsOn: model ?? botCopyName(bot, copies) ?? baseLabel(bot.agent),
    usesChatDefault: !model
  }
}
