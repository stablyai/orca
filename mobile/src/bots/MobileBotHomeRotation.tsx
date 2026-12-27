import { useState, useRef, type ReactNode } from 'react'
import { createBotHomeRotationFormHook } from '../../../src/shared/bots/use-bot-home-rotation-form'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { TextField } from '../components/composer-input/TextField'
import { ListRow } from '../components/list/ListGroup'
import { SwitchRow } from '../host-screen/workspace-options/workspace-option-rows'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { botHomeRotationSet } from './bot-home-rotation-operation'
import { botSaveErrorMessage } from './core/mobile-bot-sheet-copy'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RouteBot } from './panel/use-route-bot'

const useBotHomeRotationForm = createBotHomeRotationFormHook({ useState, useRef })

export function MobileBotHomeRotation(props: {
  routeBot: RouteBot
  client: RpcClient | null
  disabled: boolean
  hostName: string
  showToast: (message: string, durationMs?: number) => void
  banner: ReactNode
  onBack: { label: string; onPress: () => void }
}) {
  const t = useMobileTranslation()
  const { bot, applyBot } = props.routeBot
  const form = useBotHomeRotationForm(bot.homeRotation?.setting, async (patch) => {
    if (!props.client || props.disabled || bot.shareViewer) {
      return false
    }
    try {
      const reply = botHomeRotationSet.interpret(
        await botHomeRotationSet.request(
          props.client,
          { botId: bot.id, patch },
          { failWhenDisconnected: true }
        )
      )
      applyBot(reply.bot)
      return true
    } catch (error) {
      props.showToast(botSaveErrorMessage(error, props.hostName), 1800)
      return false
    }
  })
  const disabled = props.disabled || form.busy
  if (bot.shareViewer) {
    return (
      <SettingsNote>
        {t('bots.homeRotation.ownerOnly', 'Only the bot owner can manage Home rotation.')}
      </SettingsNote>
    )
  }
  return (
    <>
      <SheetHeader title={t('bots.homeRotation.title', 'Home rotation')} onBack={props.onBack} />
      {props.banner}
      <SettingsNote>
        {t(
          'bots.homeRotation.description',
          'Starts a fresh Home Chat when any configured limit is reached, once the chat is idle and not being viewed. Previous chats and tabs stay available.'
        )}
      </SettingsNote>
      <SettingsSection first>
        <SwitchRow
          label={t('bots.homeRotation.enabled', 'Rotate Home automatically')}
          value={form.draft.on}
          disabled={disabled}
          onChange={(value) => form.change('on', value)}
        />
        <TextField
          label={t('bots.homeRotation.daily', 'Daily at')}
          accessibilityLabel={t('bots.homeRotation.daily', 'Daily at')}
          value={form.draft.dailyAt}
          placeholder={t('bots.homeRotation.timePlaceholder', 'HH:mm')}
          editable={!disabled}
          onChangeText={(value) => form.change('dailyAt', value)}
          autoCorrect={false}
        />
        <TextField
          label={t('bots.homeRotation.turns', 'After ended turns')}
          accessibilityLabel={t('bots.homeRotation.turns', 'After ended turns')}
          value={form.draft.afterTurns}
          placeholder={t('bots.homeRotation.unset', 'Not set')}
          keyboardType="number-pad"
          editable={!disabled}
          onChangeText={(value) => form.change('afterTurns', value)}
        />
        <TextField
          label={t('bots.homeRotation.context', 'Context tokens')}
          accessibilityLabel={t('bots.homeRotation.context', 'Context tokens')}
          value={form.draft.contextTokens}
          placeholder={t('bots.homeRotation.unset', 'Not set')}
          keyboardType="number-pad"
          editable={!disabled}
          onChangeText={(value) => form.change('contextTokens', value)}
        />
        <SwitchRow
          label={t('bots.homeRotation.checkpoint', 'Save open items before rotating')}
          value={form.draft.saveOpenItems}
          disabled={disabled}
          onChange={(value) => form.change('saveOpenItems', value)}
        />
        <SwitchRow
          label={t('bots.homeRotation.summary', 'Summarize Home context before rotating')}
          value={form.draft.summarizeContext}
          disabled={disabled}
          onChange={(value) => form.change('summarizeContext', value)}
        />
        <SwitchRow
          label={t('bots.homeRotation.resume', 'Resume tasks in progress')}
          value={form.draft.resumeInProgress}
          disabled={disabled}
          onChange={(value) => form.change('resumeInProgress', value)}
        />
      </SettingsSection>
      <SettingsNote>
        {t(
          'bots.homeRotation.resumeHelp',
          'After rotation, the bot checks up to 20 recent tasks in progress. It can start one turn in the new Home Chat to continue eligible work you already authorized. This may use tools and incur model charges.'
        )}
      </SettingsNote>
      <SettingsNote>
        {t(
          'bots.homeRotation.mobileLimits',
          'Daily time uses HH:mm on the bot computer. Turn range: 1–100,000. Context range: 1,024–10,000,000 tokens; unknown context cannot trigger rotation. Clear a field to skip it.'
        )}
      </SettingsNote>
      <SettingsNote>
        {t(
          'bots.homeRotation.checkpointHelp',
          'Saves up to 20 item titles in memory. This is not a summary of the conversation. A save failure postpones rotation.'
        )}
      </SettingsNote>
      <SettingsNote>
        {t(
          'bots.homeRotation.summaryHelp',
          'Uses the bot’s agent with tools disabled and consumes tokens. Summarizes a bounded recent excerpt, not the entire history. Failure or new activity postpones rotation; retries wait at least 15 minutes. The generated snapshot stays in memory and may be inaccurate.'
        )}
      </SettingsNote>
      {form.dirty && !form.valid ? (
        <SettingsNote error alert>
          {t(
            'bots.homeRotation.invalid',
            'Use the ranges above and choose at least one trigger before enabling rotation.'
          )}
        </SettingsNote>
      ) : null}
      <SettingsSection>
        <ListRow
          title={
            form.busy
              ? t('bots.homeRotation.saving', 'Saving…')
              : t('bots.homeRotation.save', 'Save changes')
          }
          accent
          accessibilityRole="button"
          disabled={disabled || !form.dirty || !form.valid}
          onPress={() => void form.submit()}
        />
      </SettingsSection>
    </>
  )
}
