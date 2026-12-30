import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { BotNeedsYouBadge } from './BotNeedsYouBadge'
import { needsYouLabel } from './needs-you-label'

/** How many decisions wait on the owner; pressing it opens the next one. */
export function BotFolderNeedsYou({
  name,
  count,
  tooltip = true,
  onPress
}: {
  /** The folder, bot or Pinned, for the button's spoken name. */
  name: string
  count: number
  /** Off in a row whose hover card already says it. */
  tooltip?: boolean
  onPress: () => void
}) {
  const t = useTranslate()
  const label = needsYouLabel(t, count)
  const button = (
    <button
      type="button"
      aria-label={`${name} · ${label}`}
      className="group/needs-you -my-0.5 -mr-1 flex h-6 shrink-0 cursor-pointer items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset *:mr-0"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        onPress()
      }}
    >
      <BotNeedsYouBadge count={count} />
    </button>
  )
  if (!tooltip) {
    return button
  }
  return (
    <Tooltip>
      {/* Its name already says it. */}
      <TooltipTrigger asChild aria-describedby={undefined}>
        {button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
