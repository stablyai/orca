import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { BotNeedsYouBadge } from './BotNeedsYouBadge'
import { needsYouLabel } from './needs-you-label'

/** How many decisions wait on the owner; pressing it opens the next one. */
export function BotFolderNeedsYou({
  name,
  count,
  onPress
}: {
  /** The folder, or Pinned, for the button's spoken name. */
  name: string
  count: number
  onPress: () => void
}) {
  const t = useTranslate()
  const label = needsYouLabel(t, count)
  return (
    <Tooltip>
      {/* Its name already says it. */}
      <TooltipTrigger asChild aria-describedby={undefined}>
        <button
          type="button"
          aria-label={`${name} · ${label}`}
          className="group/needs-you -my-0.5 flex h-6 shrink-0 cursor-pointer items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onPress()
          }}
        >
          <BotNeedsYouBadge count={count} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
