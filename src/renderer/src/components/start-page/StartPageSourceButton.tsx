import { CircleDot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** One click to the search that # opens from the task. */
export function StartPageSourceButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  const label = t('startPage.fromSource', 'From an issue, PR or branch')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-ghost"
          size="icon-sm"
          aria-label={label}
          aria-keyshortcuts="#"
          onClick={onClick}
          // The model needs the room in a narrow split, where # still works.
          className="pointer-coarse:size-11 @max-[26rem]:hidden"
        >
          <CircleDot className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {`${label} (#)`}
      </TooltipContent>
    </Tooltip>
  )
}
