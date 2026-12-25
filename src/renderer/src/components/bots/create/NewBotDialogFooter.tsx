// @protected-copy scope=file
// New bot's footer: Template, share-back and Create.
import React from 'react'
import { LayoutTemplate } from 'lucide-react'
import { DEFAULT_BOT_AVATAR_COLOR } from '../../../../../shared/bots/avatars/bot-avatar-color'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { BotCreateButton } from './BotCreateButton'
import type { NewBotShareSource } from '../sharing/new-bot-from-share'
import { NewBotShareBack } from '../sharing/NewBotFromShareParts'

export function NewBotTopBand({ band }: { band: string | null }): React.JSX.Element | null {
  if (band === null) {
    return null
  }
  const style: React.CSSProperties & { '--new-bot-band': string } = {
    '--new-bot-band': band ?? DEFAULT_BOT_AVATAR_COLOR
  }
  return (
    <div
      aria-hidden
      style={style}
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[84px] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_46%,transparent),transparent)] dark:bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_26%,transparent),transparent)]"
    />
  )
}

export function NewBotDialogFooter({
  onTemplate,
  onTemplateBack,
  shareSource,
  onShareBack,
  creating,
  hostBusy
}: {
  /** Offered only before anything is typed, since it closes the dialog. */
  onTemplateBack?: () => void
  onTemplate?: () => void
  shareSource?: NewBotShareSource
  onShareBack?: () => void
  creating: boolean
  hostBusy: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter className="mt-0 shrink-0">
      {onTemplate ? (
        <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={onTemplate}>
          <LayoutTemplate aria-hidden />
          {t('bots.new.fromTemplate', 'Template')}
        </Button>
      ) : onTemplateBack ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={creating}
          onClick={onTemplateBack}
        >
          {t('bots.new.templateBack', 'Back')}
        </Button>
      ) : null}
      {shareSource ? (
        <NewBotShareBack source={shareSource} onBack={onShareBack} disabled={creating} />
      ) : null}
      <BotCreateButton type="submit" busy={creating} disabled={creating || hostBusy}>
        {t('bots.new.create', 'Create')}
      </BotCreateButton>
    </DialogFooter>
  )
}

export function BotNameSuggestion({
  name,
  onUse
}: {
  name: string
  onUse: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      className="max-w-full"
      size="xs"
      variant="outline"
      onClick={() => onUse(name)}
    >
      <span className="truncate">{t('bots.new.useName', 'Use {{name}}', { name })}</span>
    </Button>
  )
}
