import { useContext, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { BotHandleSchema } from '../../../../../shared/bots/bot-handle'
import { BOT_FAILURE_COPY } from '../../../../../shared/bots/bot-failure-copy'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsControlsOffContext, SettingsInsetGroup } from './BotSettingsRows'

export function BotHandleSetting({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const controlsOff = useContext(SettingsControlsOffContext)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [oldHost, setOldHost] = useState(false)
  const value = draft ?? bot.handle ?? ''
  const valid = value === '' || BotHandleSchema.safeParse(value).success
  const error = !valid
    ? t('bots.failures.handleInvalid', BOT_FAILURE_COPY.handleInvalid)
    : oldHost
      ? t(
          'settings.bots.handleNeedsUpdate',
          "Update Orca on this bot's computer to edit its handle."
        )
      : null

  async function save(): Promise<void> {
    if (!valid || saving || controlsOff) {
      return
    }
    setSaving(true)
    const saved = await update({ handle: value || null }).finally(() => {
      setSaving(false)
    })
    if (saved) {
      const accepted = (saved.handle ?? '') === value
      setOldHost(!accepted)
      if (accepted) {
        setDraft(null)
      }
    }
  }

  return (
    <SettingsInsetGroup
      title={<label htmlFor={id}>{t('settings.bots.handle', 'Handle')}</label>}
      foot={t(
        'settings.bots.handleHelp',
        'Used in Linear and GitHub mentions and Linear labels. Leave blank to use {{folder}}. Update existing mentions and labels after changing it.',
        { folder: bot.folder }
      )}
    >
      <form
        className="space-y-2 p-3"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <fieldset disabled={controlsOff || saving} className="flex items-center gap-2">
          <Input
            id={id}
            variant="code"
            density="compact"
            value={value}
            placeholder={bot.folder}
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={!valid}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => {
              setDraft(event.target.value)
              setOldHost(false)
            }}
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={!valid || value === (bot.handle ?? '')}
          >
            {t('settings.bots.save', 'Save')}
          </Button>
        </fieldset>
        {error ? (
          <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </SettingsInsetGroup>
  )
}
