import React from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function ActivityInboxMenuTrigger({
  label,
  active,
  icon: Icon,
  className,
  children
}: {
  label: string
  active: boolean
  icon: LucideIcon
  className?: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={active ? 'default' : 'outline'}
            size="xs"
            className={className}
            aria-label={label}
          >
            <Icon className="size-3" />
            {children}
            <ChevronDown className="size-3 @max-[240px]:hidden" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
