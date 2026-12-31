import React from 'react'
import { Plus } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutUnboundActionProps = {
  title: string
  canEnable: boolean
  addButtonRef: React.RefObject<HTMLButtonElement | null>
  onEnable: () => void
  onAppend: () => void
}

/** What a row without a binding offers: Enable restores remembered chords, otherwise Add records one. */
export function ShortcutUnboundAction({
  title,
  canEnable,
  addButtonRef,
  onEnable,
  onAppend
}: ShortcutUnboundActionProps): React.JSX.Element {
  const t = useTranslate()
  return canEnable ? (
    <Button
      type="button"
      variant="ghost-muted"
      size="xs"
      aria-label={t(
        'auto.components.settings.ShortcutCommandBlock.482a60225d',
        'Enable {{value0}}',
        { value0: title }
      )}
      onClick={onEnable}
    >
      {t('auto.components.settings.ShortcutCommandBlock.6287677c37', 'Enable')}
    </Button>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={addButtonRef}
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t(
            'auto.components.settings.ShortcutCommandBlock.01481b964c',
            'Add shortcut for {{value0}}',
            { value0: title }
          )}
          onClick={onAppend}
        >
          <Plus className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('auto.components.settings.ShortcutCommandBlock.035a822ef0', 'Add shortcut')}
      </TooltipContent>
    </Tooltip>
  )
}
