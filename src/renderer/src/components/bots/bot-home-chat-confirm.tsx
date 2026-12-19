import { useCallback } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import type { Bot, BotAgent } from '../../../../shared/bot-types'
import { botAgentLabel } from './bot-presentation'

/** Another agent can't carry the conversation, so a switch starts the Home Chat fresh. */
export function useConfirmBotAgentSwitch(): (
  bot: Pick<Bot, 'name' | 'agent'>,
  next: BotAgent
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    (bot, next) => {
      const agent = botAgentLabel(next)
      return confirm({
        title: translate('bots.agentSwitch.title', 'Switch {{name}} to {{agent}}?', {
          name: bot.name,
          agent
        }),
        description: translate(
          'bots.agentSwitch.description',
          "{{name}}'s Home Chat starts fresh on {{agent}}. The current conversation stays in history.",
          { name: bot.name, agent }
        ),
        details: (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>
              {translate('bots.agentSwitch.kept', 'Kept: soul, memory, automations, connectors')}
            </li>
            <li>{translate('bots.agentSwitch.notKept', 'Not kept: the current conversation')}</li>
            <li>
              {translate(
                'bots.agentSwitch.threads',
                "Slack threads with an existing Quibo chat keep that chat's agent"
              )}
            </li>
          </ul>
        ),
        confirmLabel: translate('bots.agentSwitch.action', 'Switch to {{agent}}', { agent }),
        // A tab in the bot's agent picker switches agents with the picker still open.
        aboveMenus: true
      })
    },
    [confirm]
  )
}
