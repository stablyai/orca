import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

export function BotHermesProfileSetting({ profile, update }: { profile?: string; update: Update }) {
  const t = useTranslate()
  const id = useId()
  const [draft, setDraft] = useState<string>()
  const value = draft ?? profile ?? ''
  const [saving, setSaving] = useState(false)
  const next = value.trim().toLowerCase()
  return (
    <form
      className="flex flex-col gap-2 border-t px-3 py-2.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (saving || next === (profile ?? '')) {
          return
        }
        setSaving(true)
        void update({ hermesProfile: next || null })
          .then((saved) => {
            if (saved) {
              setDraft(undefined)
            }
          })
          .finally(() => setSaving(false))
      }}
    >
      <label className="text-[13px] font-medium" htmlFor={id}>
        {t('settings.bots.hermesProfile', 'Hermes profile for new chats')}
      </label>
      <p className="text-xs leading-4 text-muted-foreground" id={`${id}-description`}>
        {t(
          'settings.bots.hermesProfileDescription',
          'Enter an existing profile name or default. Leave it blank to follow host settings. Existing chats keep their profile.'
        )}
      </p>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          aria-describedby={`${id}-description`}
          className="min-w-0"
          value={value}
          placeholder={t('settings.bots.hermesProfileInherit', 'Follow host settings')}
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          disabled={saving}
          onChange={(event) =>
            setDraft(event.target.value === (profile ?? '') ? undefined : event.target.value)
          }
        />
        <Button type="submit" size="sm" disabled={saving || next === (profile ?? '')}>
          {t('settings.bots.hermesProfileSave', 'Save profile')}
        </Button>
      </div>
    </form>
  )
}
