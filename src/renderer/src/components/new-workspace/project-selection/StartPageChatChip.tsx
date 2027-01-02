import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { PROJECT_ROW_ITEM } from './project-row-animation'

export function StartPageChatChip({
  selected,
  shortcut,
  badge,
  onChoose,
  children
}: {
  selected: boolean
  shortcut: ReactNode
  badge: ReactNode
  onChoose: () => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span {...{ [PROJECT_ROW_ITEM]: 'chat' }} className="relative flex shrink-0">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="choice-toggle-quiet"
            size="choice"
            aria-pressed={selected}
            onClick={onChoose}
          >
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <span className="flex items-center gap-2">
            {t('startPage.clearProject', 'Work without a project')}
            {shortcut}
          </span>
        </TooltipContent>
      </Tooltip>
      {badge}
    </span>
  )
}
