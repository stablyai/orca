import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function UsageNoteInfo({ note }: { note: string }): React.JSX.Element {
  const t = useTranslate()
  const noteId = React.useId()
  const [hoverOpen, setHoverOpen] = React.useState(false)
  const [pinned, setPinned] = React.useState(false)
  return (
    <Tooltip open={pinned || hoverOpen} onOpenChange={setHoverOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-usage-note-info
          aria-label={t(
            'auto.components.status.bar.UsageRosterPanel.noteInfo',
            'About this status'
          )}
          aria-describedby={pinned || hoverOpen ? noteId : undefined}
          aria-expanded={pinned}
          // Why: the row is a menu item; a click here must not open the provider or close the menu.
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setPinned((value) => !value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              event.stopPropagation()
              setPinned((value) => !value)
            }
          }}
          className="-m-[6px] flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Info size={13} aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent
        id={noteId}
        side="top"
        wrap="normal"
        onEscapeKeyDown={() => setPinned(false)}
        className="max-w-[240px]"
      >
        {note}
      </TooltipContent>
    </Tooltip>
  )
}
