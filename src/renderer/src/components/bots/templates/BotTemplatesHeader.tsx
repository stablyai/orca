import { ChevronLeft, Link2, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** The title and its actions; a detail shown in place of the list swaps them for the way back. */
export function BotTemplatesHeader({
  inPlace,
  searching,
  onBack,
  onFromLink,
  onBlank
}: {
  inPlace: boolean
  searching: boolean
  onBack: () => void
  onFromLink: () => void
  onBlank: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-border px-4 py-3 @min-[36rem]:pl-6',
        !inPlace && '@min-[36rem]:grid-cols-[minmax(0,1fr)_auto_auto]'
      )}
    >
      <DialogTitle className={cn('min-w-0 text-left', inPlace && '@max-[56rem]:sr-only')}>
        {t('bots.templates.title', 'Bot templates')}
      </DialogTitle>
      {inPlace ? (
        <Button
          autoFocus
          variant="ghost"
          size="sm"
          className="-ml-2 justify-self-start @min-[56rem]:hidden"
          onClick={onBack}
        >
          <ChevronLeft />
          {t('bots.templates.allTemplates', 'All templates')}
        </Button>
      ) : (
        <div className="flex items-center gap-2 @max-[36rem]:col-span-full @max-[36rem]:row-start-2 @max-[36rem]:grid @max-[36rem]:grid-cols-2">
          <Button
            variant="ghost"
            size="responsive-sm"
            className="h-auto min-h-8 whitespace-normal"
            onClick={onFromLink}
          >
            <Link2 className="size-4" />
            {t('bots.templates.fromLink', 'From a link')}
          </Button>
          <Button
            variant="outline"
            size="responsive-sm"
            className="h-auto min-h-8 whitespace-normal"
            onClick={onBlank}
          >
            <Plus className="size-4" />
            {t('bots.templates.blank', 'Blank bot')}
          </Button>
        </div>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t('bots.templates.close', 'Close')}>
              <X className="size-4" />
            </Button>
          </DialogClose>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {inPlace || searching
            ? t('bots.templates.close', 'Close')
            : t('bots.templates.closeTooltip', 'Close · Esc')}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
