import { useCallback } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAppStore } from '@/store'

export function botHomeAgentSwitchConfirmCopy(
  botName: string,
  agent: string,
  modelLabel?: string,
  executionHostId?: string
): { title: string; description: string; confirmLabel: string } {
  const label = structuredAgentLabel(agent, executionHostId)
  return {
    title: modelLabel
      ? translate(
          'bots.homeAgentSwitch.titleWithModel',
          'Switch {{name}} to {{agent}} · {{model}}?',
          { name: botName, agent: label, model: modelLabel }
        )
      : translate('bots.homeAgentSwitch.title', 'Switch {{name}} to {{agent}}?', {
          name: botName,
          agent: label
        }),
    description: translate(
      'bots.homeAgentSwitch.body',
      "Home Chat, new chats, and automations will use {{agent}}. Groups switch too. Other chats and Slack threads won't change.",
      { agent: label }
    ),
    confirmLabel: translate('bots.homeAgentSwitch.action', 'Switch to {{agent}}', {
      agent: label
    })
  }
}

/** The owner's Home Chat sets the bot's default agent, so switching its agent asks first. */
export function useConfirmBotHomeAgentSwitch(): (
  botName: string,
  agent: string,
  modelLabel?: string,
  executionHostId?: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (botName, agent, modelLabel, executionHostId) => {
      if (useAppStore.getState().settings?.skipBotAgentSwitchConfirm) {
        return true
      }
      const copy = botHomeAgentSwitchConfirmCopy(botName, agent, modelLabel, executionHostId)
      let dontAskAgain = false
      const confirmed = await confirm({
        ...copy,
        dontAskAgain: {
          onConfirmed: () => {
            dontAskAgain = true
          }
        },
        // The composer's agent picker can stay open under it.
        aboveMenus: true
      })
      if (confirmed && dontAskAgain) {
        persistConfirmationSkipPreference('skipBotAgentSwitchConfirm')
      }
      return confirmed
    },
    [confirm]
  )
}
