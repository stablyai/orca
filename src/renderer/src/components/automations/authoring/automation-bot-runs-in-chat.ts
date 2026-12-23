import { translate } from '@/i18n/i18n'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { getAgentLabel } from './automation-draft-model'
import {
  isNewBotAutomationConversation,
  type Automation,
  type AutomationBotTarget
} from '../../../../../shared/automations/automation-definition'

/** The chat a bot automation runs in when it names one, by the title saved with it. */
export function botTargetChatTitle(chat: NonNullable<AutomationBotTarget['chat']>): string {
  return chat.title || translate('automations.botTarget.runsInUntitledChat', 'An untitled chat')
}

/** A run in a chat continues it on that chat's agent, not the automation's saved one. */
export function runsOnChatAgent(automation: Pick<Automation, 'bot'>): boolean {
  return automation.bot !== undefined && !isNewBotAutomationConversation(automation.bot.runsIn)
}

/** The agent an automation's runs start on, by name. */
export function automationAgentLabel(automation: Pick<Automation, 'bot' | 'agentId'>): string {
  if (runsOnChatAgent(automation)) {
    return translate('automations.botTarget.agentInChat', "This chat's agent")
  }
  return automation.bot ? botAgentLabel(automation.agentId) : getAgentLabel(automation.agentId)
}

/** The chat a bot automation's runs continue: the one it names, else the bot's Chat. Null for a new
 *  conversation each run, or when the bot's name is unknown. */
export function botRunsInChatLabel(
  target: AutomationBotTarget,
  botName: string | null | undefined
): string | null {
  if (target.chat) {
    return botTargetChatTitle(target.chat)
  }
  if (isNewBotAutomationConversation(target.runsIn) || !botName) {
    return null
  }
  return translate('automations.botTarget.chat', "{{name}}'s Chat", { name: botName })
}
