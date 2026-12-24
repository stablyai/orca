import React from 'react'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from '@/components/ui/accordion'
import { useTranslate } from '@/i18n/use-translate'
import { hiddenCommentLabel } from '../../../../shared/github/comments/hidden-comment-label'

/** Folds a comment hidden on GitHub behind GitHub's reason. */
export function HiddenCommentFold({
  hiddenReason,
  author,
  defaultOpen = false,
  children
}: {
  hiddenReason: string
  author: string
  defaultOpen?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="min-w-0 rounded-lg border border-border/40 bg-card/40 px-3">
      <Accordion
        type="single"
        collapsible
        defaultValue={defaultOpen ? 'hidden-comment' : undefined}
      >
        <AccordionItem value="hidden-comment">
          <AccordionTrigger>
            <span className="min-w-0 truncate text-[13px] text-muted-foreground">
              {hiddenCommentLabel(hiddenReason, author, t)}
            </span>
          </AccordionTrigger>
          <AccordionContent>{children}</AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
