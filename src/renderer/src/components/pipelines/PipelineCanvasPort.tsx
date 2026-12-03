import type { ComponentProps } from 'react'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

export const canvasPortTop = 14

export function PipelineCanvasPort({
  side,
  label,
  active,
  ...props
}: ComponentProps<typeof Button> & { side: 'input' | 'output'; label: string; active?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={active ? 'outline-strong' : 'outline'}
          size="icon-xs-round"
          className={cn(
            'absolute -translate-y-1/2',
            side === 'input' ? 'left-0 -translate-x-1/2' : 'right-0 translate-x-1/2 touch-none'
          )}
          style={{ top: canvasPortTop }}
          {...props}
        >
          <ArrowRight className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>{label}</TooltipContent>
    </Tooltip>
  )
}
