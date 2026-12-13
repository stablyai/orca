import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

export function UsagePollingRow({
  id,
  title,
  description,
  aboutLabel,
  keywords,
  children
}: {
  id: string
  title: string
  description: string
  aboutLabel: string
  keywords?: string[]
  children: ReactNode
}): React.JSX.Element {
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={keywords}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Label htmlFor={id} className="min-w-0">
          <span className="truncate">{title}</span>
        </Label>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={aboutLabel} className="shrink-0">
              <Info className="size-3.5 text-muted-foreground" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-xs">
            {description}
          </TooltipContent>
        </Tooltip>
      </div>
      <span id={`${id}-description`} className="sr-only">
        {description}
      </span>
      {children}
    </SearchableSetting>
  )
}
