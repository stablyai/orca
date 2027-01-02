import React, { useRef } from 'react'
import { FileText } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubProjectRow } from '#shared/github/projects/project-types'

type Props = {
  draft: GitHubProjectRow | null
  onClose: () => void
}

/** A draft has no number or repository, so its loaded title and body are all there is to read. */
export default function ProjectDraftSheet({ draft, onClose }: Props): React.JSX.Element {
  const t = useTranslate()
  const openerRef = useRef<HTMLElement>(null)
  return (
    <Sheet open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        aria-describedby={undefined}
        className="w-full sm:max-w-[720px] lg:max-w-[860px]"
        onOpenAutoFocus={() => {
          openerRef.current = currentFocusTarget()
        }}
        onCloseAutoFocus={() => returnFocusFromBody(openerRef.current)}
      >
        {draft ? (
          <>
            <div className="flex-none border-b border-border/60 pr-8">
              <SheetHeader>
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <FileText className="size-3.5 shrink-0" />
                  {t('auto.components.github.project.ProjectCell.6efdc0d920', 'Draft')}
                </div>
                <SheetTitle className="wrap-anywhere">{draft.content.title}</SheetTitle>
              </SheetHeader>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm scrollbar-sleek">
              {draft.content.body?.trim() ? (
                <CommentMarkdown
                  content={draft.content.body}
                  extension={gitHubEmojiMarkdown}
                  variant="document"
                />
              ) : (
                <span className="italic text-muted-foreground">
                  {t('auto.components.GitHubItemDialog.9b9cb55994', 'No description provided.')}
                </span>
              )}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
