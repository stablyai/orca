import { useState } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Solid and filled is pinned, dashed and hollow is not. Pointing at it shows what a click leaves. */
export function StartPageProjectPin({
  pinned,
  dropsInPins,
  onToggle
}: {
  pinned: boolean
  /** While its chip is dragged: whether a drop would leave it pinned. */
  dropsInPins: boolean | null
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [pointed, setPointed] = useState(false)
  const dragged = dropsInPins !== null
  const pinnedNext = dropsInPins ?? (pointed ? !pinned : pinned)
  const label = pinned
    ? t('startPage.unpinProject', 'Unpin project')
    : t('startPage.pinProject', 'Pin project')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          // The chip's own menu and Alt+P pin from the keyboard.
          tabIndex={-1}
          data-project-pin=""
          aria-label={label}
          onPointerEnter={() => setPointed(true)}
          onPointerLeave={() => setPointed(false)}
          onClick={(event) => {
            // The next chip slides under the pointer, so a double click must not pin that one too.
            if (event.detail > 1) {
              return
            }
            setPointed(false)
            onToggle()
          }}
          className={cn(
            'absolute -top-2 -left-1 z-10 grid size-4 place-items-center rounded border border-ring bg-popover transition-[opacity,scale] duration-100 motion-reduce:transition-none',
            'after:absolute after:-inset-x-0.5 after:-top-1.5 after:bottom-0',
            pinnedNext ? 'text-foreground' : 'border-dashed text-muted-foreground',
            !dragged &&
              'pointer-events-none scale-50 opacity-0 group-hover/chip:pointer-events-auto group-hover/chip:scale-100 group-hover/chip:opacity-100 group-has-focus-visible/chip:scale-100 group-has-focus-visible/chip:opacity-100'
          )}
        >
          {pinned && !pinnedNext ? (
            <PinOff className="size-2.5" />
          ) : (
            <Pin className={cn('size-2.5', pinnedNext && 'fill-current')} />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}
