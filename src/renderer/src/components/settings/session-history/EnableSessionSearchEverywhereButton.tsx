import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function EnableSessionSearchEverywhereButton({
  available,
  disabled,
  targetNames,
  onClick
}: {
  available: boolean
  disabled: boolean
  /** Named on hover when one sits behind "Show more"; null when every switch is in view. */
  targetNames: readonly string[] | null
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          // Keeps its place while hidden, so the page does not jump.
          className={cn(!available && 'invisible')}
          onClick={onClick}
        >
          {t('sessionHistory.settings.enableOnAll', 'Enable everywhere')}
        </Button>
      </TooltipTrigger>
      {targetNames ? (
        <TooltipContent
          side="top"
          sideOffset={4}
          className="max-w-[min(24rem,calc(100vw-1rem))] break-words whitespace-pre-line"
        >
          {targetNames.join('\n')}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
