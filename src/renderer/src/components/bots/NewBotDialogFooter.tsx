// @protected-copy scope=file
// New bot's footer: Template, share-back and Create.
import React from 'react'
import { LayoutTemplate } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { BotCreateButton } from './BotCreateButton'
import type { NewBotShareSource } from './sharing/new-bot-from-share'
import { NewBotShareBack } from './sharing/NewBotFromShareParts'

export function NewBotDialogFooter({
  onTemplate,
  shareSource,
  onShareBack,
  creating,
  hostBusy
}: {
  onTemplate?: () => void
  shareSource?: NewBotShareSource
  onShareBack?: () => void
  creating: boolean
  hostBusy: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter
      className="@container/bot-footer mt-0 shrink-0"
      start={
        onTemplate ? (
          <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={onTemplate}>
            <LayoutTemplate aria-hidden />
            <span className="@max-[24rem]/bot-footer:hidden">
              {t('bots.templates.browse', 'Browse templates')}
            </span>
            <span className="@min-[24rem]/bot-footer:hidden">
              {t('bots.new.fromTemplate', 'Template')}
            </span>
          </Button>
        ) : shareSource ? (
          <NewBotShareBack source={shareSource} onBack={onShareBack} disabled={creating} />
        ) : null
      }
    >
      <BotCreateButton type="submit" busy={creating} disabled={creating || hostBusy}>
        {t('bots.new.create', 'Create')}
      </BotCreateButton>
    </DialogFooter>
  )
}
