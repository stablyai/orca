// New bot's optional identity box: who the bot is and what it does. A typed one seeds SOUL.md the way a
// template's purpose does; Enter adds a line and ⌘↩ still creates.
import { useId } from 'react'
import { Label } from '@/components/ui/label'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_PURPOSE_MAX_LENGTH } from '../../../../shared/bots/bot-proposal'
// The count shows once the text nears the limit.
const COUNTER_FROM = Math.floor(BOT_PURPOSE_MAX_LENGTH * 0.8)

export function NewBotPurposeField({
  value,
  prefilled,
  optional,
  tooLong,
  sentLength,
  onChange
}: {
  value: string
  /** A template's text: no counter until it is edited, since it is sent as the template wrote it. */
  prefilled?: string
  optional?: boolean
  tooLong: boolean
  /** How long the purpose Create sends is; a cleared box sends a proposal's own. */
  sentLength: number
  onChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fieldId = useId()
  const counterId = useId()
  const showCounter = value.length >= COUNTER_FROM && value !== prefilled
  return (
    <div>
      <Label variant="settings" htmlFor={fieldId} className="mb-1">
        {t('bots.new.purposeLabel', 'Identity')}
        {optional ? (
          <span className="font-normal">{t('bots.handToBot.optional', '(optional)')}</span>
        ) : null}
      </Label>
      {/* Keep padding outside the scrolling field so it shows whole lines. */}
      <div className="rounded-md border border-input px-3 py-2 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 has-disabled:opacity-50 has-aria-invalid:border-destructive has-aria-invalid:ring-destructive/20 dark:bg-input/30 dark:has-aria-invalid:ring-destructive/40">
        <ImeTextarea
          id={fieldId}
          className="block max-h-[7lh] min-h-[3lh] w-full resize-none border-0 bg-transparent p-0 text-sm leading-5 outline-none scrollbar-sleek placeholder:text-muted-foreground [field-sizing:content]"
          rows={3}
          autoComplete="off"
          aria-label={t('bots.new.purposeLabel', 'Identity')}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong || showCounter ? counterId : undefined}
          value={value}
          maxLength={BOT_PURPOSE_MAX_LENGTH}
          placeholder={t('bots.new.purposePlaceholder', 'Who it is and what it does')}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      {tooLong ? (
        <p id={counterId} role="alert" className="mt-1 text-xs text-destructive">
          {`${t('bots.new.validation.identityTooLong', 'Too long')} · ${sentLength}/${BOT_PURPOSE_MAX_LENGTH}`}
        </p>
      ) : showCounter ? (
        <p id={counterId} className="mt-1 text-right text-xs tabular-nums text-muted-foreground">
          {value.length}/{BOT_PURPOSE_MAX_LENGTH}
        </p>
      ) : null}
    </div>
  )
}
