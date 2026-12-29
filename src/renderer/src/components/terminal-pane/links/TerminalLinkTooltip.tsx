import { useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { PaneLinkTooltip } from '@/lib/pane-manager/terminal-links/pane-link-tooltip'

export function TerminalLinkTooltip({ tooltip }: { tooltip: PaneLinkTooltip }): React.ReactNode {
  const view = useSyncExternalStore(tooltip.subscribe, tooltip.getView)
  // A hidden pane must not bring its old tooltip back when it is shown again.
  useEffect(() => tooltip.dismiss, [tooltip])
  if (!view) {
    return null
  }
  const { text, left, top, height } = view
  return (
    <Tooltip
      open
      onOpenChange={(open) => {
        if (!open) {
          tooltip.dismiss()
        }
      }}
    >
      {createPortal(
        <TooltipTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed" style={{ left, top, height }} />
        </TooltipTrigger>,
        document.body
      )}
      <TooltipContent
        side="top"
        sideOffset={4}
        collisionPadding={8}
        wrap="normal"
        className="max-w-[min(40rem,calc(100vw-1rem))] break-all"
      >
        {text}
      </TooltipContent>
    </Tooltip>
  )
}
