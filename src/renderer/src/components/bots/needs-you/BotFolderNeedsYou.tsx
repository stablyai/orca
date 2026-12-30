import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { BotNeedsYouButton } from './BotNeedsYouBadge'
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
        <BotNeedsYouButton name={name} count={count} onPress={onPress} />
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
