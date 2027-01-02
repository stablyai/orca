import { useRef } from 'react'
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
  const hoverRef = useRef<HTMLDivElement>(null)
  return (
    <Tooltip disableHoverableContent={false}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          // Keeps its place while hidden, so the page does not jump.
          className={cn(!available && 'invisible')}
          onClick={onClick}
          onKeyDown={(event) => {
            const step = { ArrowDown: 48, ArrowUp: -48 }[event.key]
            if (step && hoverRef.current) {
              event.preventDefault()
              hoverRef.current.firstElementChild?.scrollBy({ top: step })
            }
          }}
        >
          {t('sessionHistory.settings.enableOnAll', 'Enable everywhere')}
        </Button>
      </TooltipTrigger>
      {targetNames ? (
        <TooltipContent
          ref={hoverRef}
          side="top"
          sideOffset={4}
          className="pointer-events-auto max-w-[min(24rem,calc(100vw-1rem))]"
        >
          <div className="max-h-[calc(var(--radix-tooltip-content-available-height)-1rem)] overflow-y-auto break-words whitespace-pre-line scrollbar-sleek">
            {targetNames.join('\n')}
          </div>
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
