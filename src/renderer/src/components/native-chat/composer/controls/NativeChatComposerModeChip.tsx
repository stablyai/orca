import type { ComponentProps } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function NativeChatComposerModeChip({
  actionLabel,
  active,
  label,
  children,
  ...props
}: ComponentProps<typeof Button> & {
  actionLabel: string
  active: boolean
  label?: string
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? 'composer-mode-active' : 'composer-mode'}
          size={active ? 'xs' : label ? 'sm' : 'icon-toolbar'}
          aria-label={actionLabel}
          className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          {...props}
        >
          {children}
          {label && (
            <span data-composer-label className="inline-flex items-center gap-1">
              {label}
              {active && <X aria-hidden />}
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {actionLabel}
      </TooltipContent>
    </Tooltip>
  )
}
