import { useCallback } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAppStore } from '@/store'

/** The owner's Home Chat sets the bot's default agent, so switching its agent asks first. */
export function useConfirmBotHomeAgentSwitch(): (
  botName: string,
  agent: string,
  modelLabel?: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (botName, agent, modelLabel) => {
      if (useAppStore.getState().settings?.skipBotAgentSwitchConfirm) {
        return true
      }
      const label = structuredAgentLabel(agent)
      let dontAskAgain = false
      const confirmed = await confirm({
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
          "Home Chat, new chats, and automations will use {{agent}}. Other chats and Slack threads won't change.",
          { agent: label }
        ),
        confirmLabel: translate('bots.homeAgentSwitch.action', 'Switch to {{agent}}', {
          agent: label
        }),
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
