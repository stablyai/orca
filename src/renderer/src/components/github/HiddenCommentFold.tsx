import React, { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { hiddenCommentLabel } from '../../../../shared/github/comments/hidden-comment-label'

/** Folds a comment hidden on GitHub; a visible one needs it too, so hiding it mid-reply keeps the text. */
export function HiddenCommentFold({
  hiddenReason,
  author,
  defaultOpen = false,
  children
}: {
  hiddenReason: string | undefined
  author: string
  defaultOpen?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const contentId = useId()
  const [open, setOpen] = useState(!hiddenReason || defaultOpen)
  const [opened, setOpened] = useState(open)
  if (!hiddenReason && !open) {
    setOpen(true)
  }
  if (open && !opened) {
    setOpened(true)
  }
  // Plain content: Radix measures each one on mount, which every visible comment would pay for.
  return (
    <div className={cn('min-w-0', hiddenReason && 'rounded-lg border border-border/40 bg-card/40')}>
      {hiddenReason ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger variant="summary" aria-controls={contentId}>
            <span className="min-w-0 truncate text-[13px] font-medium">
              {hiddenCommentLabel(hiddenReason, author, t)}
            </span>
            <ChevronDown className="size-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
          </CollapsibleTrigger>
        </Collapsible>
      ) : null}
      {/* Stays mounted once opened, so closing the fold keeps a typed reply. */}
      <Collapse id={contentId} open={open} keepMounted>
        {opened ? <div className={cn(hiddenReason && 'px-2.5 pb-2')}>{children}</div> : null}
      </Collapse>
    </div>
  )
}
