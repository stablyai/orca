import { useCallback } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Bot, BotAgent } from '../../../../shared/bot-types'
import { BOTS_SETTINGS_SECTION_ID } from '../settings/bots/bot-settings-section-ids'
import { botAgentLabel } from './bot-presentation'

/** A new Home Chat drops only the conversation, so the owner hears what stays before it goes. */
export function useConfirmNewHomeChat(): (bot: Pick<Bot, 'name'>) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (bot) => {
      const { settings, updateSettings, openSettingsPage, openSettingsTarget } =
        useAppStore.getState()
      if (settings?.skipNewHomeChatConfirm) {
        return true
      }
      return confirm({
        title: translate('bots.newHomeChat.title', 'Start a new Home Chat?'),
        description: translate(
          'bots.newHomeChat.description',
          '{{name}} keeps its soul and memory, but not this conversation.',
          { name: bot.name }
        ),
        confirmLabel: translate('bots.newHomeChat.action', 'New Home Chat'),
        dontAskAgain: {
          onConfirmed: () =>
            persistConfirmationSkipPreference({
              updates: { skipNewHomeChatConfirm: true },
              settingsSectionId: BOTS_SETTINGS_SECTION_ID,
              updateSettings,
              openSettingsPage,
              // The switch to ask again lives in Settings › Bots, not General.
              openSettingsTarget: () => openSettingsTarget({ pane: 'bots', repoId: null })
            })
        }
      })
    },
    [confirm]
  )
}

/** Another agent can't carry the conversation, so a switch starts the Home Chat fresh. Asked once
 *  the owner has picked the agent's model, which the title names when it can. */
export function useConfirmBotAgentSwitch(): (
  bot: Pick<Bot, 'name' | 'agent'>,
  next: BotAgent,
  modelLabel?: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    (bot, next, modelLabel) => {
      const agent = botAgentLabel(next)
      return confirm({
        title: modelLabel
          ? translate(
              'bots.agentSwitch.titleWithModel',
              'Switch {{name}} to {{agent}} · {{model}}?',
              {
                name: bot.name,
                agent,
                model: modelLabel
              }
            )
          : translate('bots.agentSwitch.title', 'Switch {{name}} to {{agent}}?', {
              name: bot.name,
              agent
            }),
        description: translate('bots.agentSwitch.body', 'Home Chat starts fresh. Memory stays.'),
        confirmLabel: translate('bots.agentSwitch.switch', 'Switch'),
        // A model pick in the bot's agent picker asks with the picker still open.
        aboveMenus: true
      })
    },
    [confirm]
  )
}
