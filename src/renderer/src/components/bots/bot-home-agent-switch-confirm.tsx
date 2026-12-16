import { useCallback } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAppStore } from '@/store'
import { BOTS_SETTINGS_SECTION_ID } from '../settings/bots/bot-settings-section-ids'

function skipBotAgentSwitchConfirm(): void {
  const { updateSettings, openSettingsPage, openSettingsTarget } = useAppStore.getState()
  persistConfirmationSkipPreference({
    updates: { skipBotAgentSwitchConfirm: true },
    settingsSectionId: BOTS_SETTINGS_SECTION_ID,
    updateSettings,
    openSettingsPage,
    // The switch to ask again lives in Settings › Bots, not General.
    openSettingsTarget: () => openSettingsTarget({ pane: 'bots', repoId: null })
  })
}

/** The owner's Home Chat sets the bot's default agent, so switching its agent asks first. */
export function useConfirmBotHomeAgentSwitch(): (
  botName: string,
  agent: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (botName, agent) => {
      if (useAppStore.getState().settings?.skipBotAgentSwitchConfirm) {
        return true
      }
      const label = structuredAgentLabel(agent)
      let dontAskAgain = false
      const confirmed = await confirm({
        title: translate('bots.homeAgentSwitch.title', 'Switch {{name}} to {{agent}}?', {
          name: botName,
          agent: label
        }),
        description: translate(
          'bots.homeAgentSwitch.body',
          "This chat, new chats, and automations will use {{agent}}. Other chats and Slack threads won't change.",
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
        skipBotAgentSwitchConfirm()
      }
      return confirmed
    },
    [confirm]
  )
}
