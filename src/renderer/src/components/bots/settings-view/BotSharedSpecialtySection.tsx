// Owner-only short specialty shared with always-allowed paired computers; off by default.
import { useContext, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useBlurSaveOnUnmount } from '@/lib/text-input/focus/use-blur-save-on-unmount'
import {
  BOT_SHARED_SPECIALTY_MAX_LENGTH,
  BotSharedSpecialtySchema,
  type Bot
} from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { SettingsControlsOffContext, SettingsInsetGroup } from './BotSettingsRows'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

export function BotSharedSpecialtySection({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const inputId = useId()
  const saved = bot.sharedSpecialty ?? ''
  const revision = bot.sharedSpecialtyRevision ?? 0
  const [edit, setEdit] = useState<{ value: string; base: string; revision: number } | null>(null)
  const draft = edit?.value ?? saved
  const [saving, setSaving] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const pendingRef = useRef(false)

  // Another window changed the owner's choice. Never auto-save an older draft over it.
  if (!saving && edit && (saved !== edit.base || revision !== edit.revision)) {
    setEdit(null)
    setValidationError(null)
  }

  const save = async (value: string): Promise<void> => {
    if (pendingRef.current) {
      return
    }
    setValidationError(null)
    if (value === saved) {
      setEdit(null)
      return
    }
    pendingRef.current = true
    setEdit({ value, base: saved, revision })
    setSaving(true)
    await update({
      sharedSpecialty: value || null,
      expectedSharedSpecialtyRevision: revision
    }).finally(() => {
      // The saved prop may have changed in another window during this request.
      setEdit(null)
      pendingRef.current = false
      setSaving(false)
    })
  }

  const commitDraft = async (): Promise<void> => {
    const line = toSafeDisplayLine(draft)
    if (line === '') {
      return save('')
    }
    const parsed = BotSharedSpecialtySchema.safeParse(draft)
    if (!parsed.success) {
      setValidationError(
        Array.from(line).length > BOT_SHARED_SPECIALTY_MAX_LENGTH
          ? t('bots.settingsView.sharedSpecialty.tooLong', 'Use {{max}} characters or fewer.', {
              max: BOT_SHARED_SPECIALTY_MAX_LENGTH
            })
          : t('bots.settingsView.sharedSpecialty.invalid', 'Enter a single line of plain text.')
      )
      return
    }
    await save(parsed.data)
  }

  useBlurSaveOnUnmount(() => !saving && !pendingRef.current && draft !== saved, commitDraft)

  const errorId = `${inputId}-error`
  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.sharedSpecialty.groupTitle', 'Paired computers')}
      foot={t(
        'bots.settingsView.sharedSpecialty.scope',
        'Off by default; never reads Soul or memory. Shown to every paired computer set to always allow messages to bots here.'
      )}
    >
      <div className="flex flex-col gap-1.5 px-3 py-2.5">
        <label htmlFor={inputId} className="text-[13px] font-medium leading-[18px] text-foreground">
          {t('bots.settingsView.sharedSpecialty.label', 'Shared specialty')}
        </label>
        <div
          className="flex min-w-0 items-center gap-1.5"
          onBlur={(event) => {
            if (!saving && edit !== null && !event.currentTarget.contains(event.relatedTarget)) {
              void commitDraft()
            }
          }}
        >
          <Input
            id={inputId}
            density="compact"
            value={draft}
            disabled={controlsOff || saving}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={validationError !== null}
            aria-describedby={validationError ? errorId : undefined}
            placeholder={t(
              'bots.settingsView.sharedSpecialty.placeholder',
              'Not shared (e.g. Backend PR reviews)'
            )}
            className="min-w-0 flex-1"
            onChange={(event) => {
              const value = event.target.value
              setEdit(value === saved ? null : { value, base: saved, revision })
              setValidationError(null)
            }}
            onKeyDown={(event) => {
              if (isImeCompositionKeyDown(event)) {
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setEdit(null)
                setValidationError(null)
              }
            }}
          />
          {saved || draft !== '' ? (
            <Button
              type="button"
              variant="ghost-inset"
              size="toolbar"
              disabled={controlsOff || saving}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void save('')}
            >
              {t('bots.settingsView.sharedSpecialty.clear', 'Clear')}
            </Button>
          ) : null}
        </div>
        {validationError ? (
          <p id={errorId} role="alert" className="text-xs leading-4 text-destructive">
            {validationError}
          </p>
        ) : null}
      </div>
    </SettingsInsetGroup>
  )
}
