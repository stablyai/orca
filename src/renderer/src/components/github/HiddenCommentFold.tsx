import React, { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible'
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
  if (!hiddenReason && !open) {
    setOpen(true)
  }
  // A plain content element: Radix measures each one on mount, which every visible comment would pay.
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn('min-w-0', hiddenReason && 'rounded-lg border border-border/40 bg-card/40')}
    >
      {hiddenReason ? (
        <CollapsibleTrigger
          variant="summary"
          className="px-3 text-[13px]"
          aria-controls={open ? contentId : undefined}
        >
          <span className="min-w-0 truncate">{hiddenCommentLabel(hiddenReason, author, t)}</span>
          <ChevronDown className="size-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
      ) : null}
      {open ? (
        <div id={contentId} className={cn(hiddenReason && 'px-3 pb-2')}>
          {children}
        </div>
      ) : null}
    </Collapsible>
  )
}
