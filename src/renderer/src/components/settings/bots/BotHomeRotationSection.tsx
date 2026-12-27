import { useContext, useId, useState, useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { setBotHomeRotation } from '@/lib/bot-home-rotation'
import type { Bot } from '#shared/bot-types'
import { createBotHomeRotationFormHook } from '#shared/bots/use-bot-home-rotation-form'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { SettingsControlsOffContext } from '../../bots/settings-view/BotSettingsRows'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'

const useBotHomeRotationForm = createBotHomeRotationFormHook({ useState, useRef })

export function BotHomeRotationSection({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const offline = useContext(SettingsControlsOffContext)
  const form = useBotHomeRotationForm(bot.homeRotation?.setting, async (patch) => {
    if (offline || bot.shareViewer) {
      return false
    }
    try {
      await setBotHomeRotation(bot, patch)
      return true
    } catch (error) {
      toast.error(botErrorMessage(error))
      return false
    }
  })
  const fields = [
    {
      key: 'dailyAt',
      label: t('bots.homeRotation.daily', 'Daily at'),
      type: 'time',
      help: t(
        'bots.homeRotation.dailyHelp',
        'Uses the bot computer’s local time. Leave empty to skip.'
      )
    },
    {
      key: 'afterTurns',
      label: t('bots.homeRotation.turns', 'After ended turns'),
      type: 'number',
      min: 1,
      max: 100000,
      help: t('bots.homeRotation.turnsHelp', '1–100,000 turns. Leave empty to skip.')
    },
    {
      key: 'contextTokens',
      label: t('bots.homeRotation.context', 'Context tokens'),
      type: 'number',
      min: 1024,
      max: 10000000,
      help: t(
        'bots.homeRotation.contextHelp',
        '1,024–10,000,000 tokens. Unknown context cannot trigger rotation. Leave empty to skip.'
      )
    }
  ] as const
  if (bot.shareViewer) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('bots.homeRotation.ownerOnly', 'Only the bot owner can manage Home rotation.')}
      </p>
    )
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        void form.submit()
      }}
    >
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.homeRotation.description',
          'Starts a fresh Home Chat when any configured limit is reached, once the chat is idle and not being viewed. Previous chats and tabs stay available.'
        )}
      </p>
      <fieldset disabled={offline || form.busy} className="space-y-4">
        <SettingsSwitchRow
          label={t('bots.homeRotation.enabled', 'Rotate Home automatically')}
          checked={form.draft.on}
          onChange={() => form.change('on', !form.draft.on)}
        />
        {fields.map((field) => (
          <SettingsRow
            key={field.key}
            label={field.label}
            htmlFor={`${id}-${field.key}`}
            description={field.help}
            control={
              <Input
                id={`${id}-${field.key}`}
                type={field.type}
                min={'min' in field ? field.min : undefined}
                max={'max' in field ? field.max : undefined}
                step={field.type === 'number' ? 1 : 60}
                value={form.draft[field.key]}
                onChange={(event) => form.change(field.key, event.target.value)}
                className="w-40 max-w-full"
              />
            }
          />
        ))}
        <SettingsSwitchRow
          label={t('bots.homeRotation.checkpoint', 'Save open items before rotating')}
          description={t(
            'bots.homeRotation.checkpointHelp',
            'Saves up to 20 item titles in memory. This is not a summary of the conversation. A save failure postpones rotation.'
          )}
          checked={form.draft.saveOpenItems}
          onChange={() => form.change('saveOpenItems', !form.draft.saveOpenItems)}
        />
        <SettingsSwitchRow
          label={t('bots.homeRotation.summary', 'Summarize Home context before rotating')}
          description={t(
            'bots.homeRotation.summaryHelp',
            'Uses the bot’s agent with tools disabled and consumes tokens. Summarizes a bounded recent excerpt, not the entire history. Failure or new activity postpones rotation; retries wait at least 15 minutes. The generated snapshot stays in memory and may be inaccurate.'
          )}
          checked={form.draft.summarizeContext}
          onChange={() => form.change('summarizeContext', !form.draft.summarizeContext)}
        />
        <SettingsSwitchRow
          label={t('bots.homeRotation.resume', 'Resume tasks in progress')}
          description={t(
            'bots.homeRotation.resumeHelp',
            'After rotation, the bot checks up to 20 recent tasks in progress. It can start one turn in the new Home Chat to continue eligible work you already authorized. This may use tools and incur model charges.'
          )}
          checked={form.draft.resumeInProgress}
          onChange={() => form.change('resumeInProgress', !form.draft.resumeInProgress)}
        />
        {form.dirty && !form.valid ? (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'bots.homeRotation.invalid',
              'Use the ranges above and choose at least one trigger before enabling rotation.'
            )}
          </p>
        ) : null}
        <Button type="submit" size="sm" disabled={!form.dirty || !form.valid}>
          {form.busy
            ? t('bots.homeRotation.saving', 'Saving…')
            : t('bots.homeRotation.save', 'Save changes')}
        </Button>
      </fieldset>
    </form>
  )
}
