import React, { useCallback, useMemo } from 'react'
import { Check, Copy, Trash, Trash2 } from 'lucide-react'
import {
  getDiffCommentLineLabel,
  getDiffCommentSource
} from '@/lib/source-control/review/comments/diff-comment-compat'
import { formatDiffComment } from '../../../../../../shared/file-review/diff-comments-format'
import { cn } from '@/lib/class-names'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import { useIsSourceControlCard } from '../panel/worktree-scope'
import { useCopyFeedbackState } from './copy-feedback'
import {
  aiReviewSeverityClassName,
  aiReviewSeverityLabel
} from '@/components/ai-review/ai-review-copy'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { listedPathSpelling } from '../../../../../../shared/git/status/git-path-decoration'

function getLocalizedDiffCommentLineLabel(
  comment: Pick<DiffComment, 'lineNumber' | 'startLine'>,
  t: Translate = translate
): string {
  // Line zero is the file-level note sentinel, not a real line.
  if (comment.lineNumber === 0) {
    return t(
      'auto.components.right.sidebar.source.control.diff.comments.list.cefacd0ec7',
      'whole file'
    )
  }
  if (comment.startLine !== undefined && comment.startLine !== comment.lineNumber) {
    return t(
      'auto.components.right.sidebar.SourceControl.d97ef8f221',
      'lines {{value0}}-{{value1}}',
      {
        value0: comment.startLine,
        value1: comment.lineNumber
      }
    )
  }
  return t('auto.components.right.sidebar.SourceControl.6f8bfa0eb9', 'line {{value0}}', {
    value0: comment.lineNumber
  })
}

export function DiffCommentsInlineList({
  comments,
  worktreeId,
  onDelete,
  onClearFile,
  onOpen
}: {
  comments: DiffComment[]
  worktreeId: string
  onDelete: (commentId: string) => void
  onClearFile: (filePath: string, ids: string[]) => void
  // Open its diff/editor and reveal the note through scrollToDiffCommentId.
  onOpen: (comment: DiffComment) => void
}): React.JSX.Element {
  const t = useTranslate()
  // A folder card's page already scrolls as a whole.
  const isCard = useIsSourceControlCard()
  const groups = useMemo(() => {
    const foldsUnicodeSpellings = lazyWorktreeHostFoldsUnicodeSpellings(worktreeId)
    const map = new Map<string, DiffComment[]>()
    const isGrouped = (path: string): boolean => map.has(path)
    for (const c of comments) {
      const key = listedPathSpelling(c.filePath, isGrouped, foldsUnicodeSpellings)
      const list = map.get(key) ?? []
      list.push(c)
      map.set(key, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.lineNumber - b.lineNumber)
    }
    return Array.from(map.entries())
  }, [comments, worktreeId])

  const [copiedId, showCopiedId] = useCopyFeedbackState<string | null>(null)

  const handleCopyOne = useCallback(
    async (c: DiffComment): Promise<void> => {
      const copied = await copyClipboardText({
        text: formatDiffComment(c),
        failureMessage: translate(
          'auto.components.right.sidebar.SourceControl.diffCommentNotesCopyFailed',
          'Failed to copy notes'
        )
      })
      if (copied) {
        showCopiedId(c.id)
      }
    },
    [showCopiedId]
  )

  if (comments.length === 0) {
    return (
      <div className="px-6 py-2 text-[11px] text-muted-foreground">
        {t(
          'auto.components.right.sidebar.SourceControl.ac8cbe3bf5',
          'Hover over a line in the diff view and click the + to add a note.'
        )}
      </div>
    )
  }

  return (
    <div className={cn('bg-muted/20', !isCard && 'max-h-[40vh] overflow-y-auto scrollbar-sleek')}>
      {groups.map(([filePath, list]) => (
        <div key={filePath} className="px-3 py-1.5">
          <div className="group/file flex items-center gap-1">
            <button
              type="button"
              className="block min-w-0 flex-1 truncate text-left text-[10px] font-medium text-muted-foreground hover:text-foreground"
              onClick={() => {
                const first = list[0]
                if (first) {
                  onOpen(first)
                }
              }}
              title={t(
                'auto.components.right.sidebar.SourceControl.0d963bf982',
                'Open {{value0}}',
                { value0: filePath }
              )}
            >
              {filePath}
            </button>
            <button
              type="button"
              className="shrink-0 rounded p-0.5 text-muted-foreground can-hover:opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover/file:opacity-100"
              onClick={() =>
                onClearFile(
                  filePath,
                  list.map((comment) => comment.id)
                )
              }
              title={t(
                'auto.components.right.sidebar.SourceControl.59654650d3',
                'Clear notes for {{value0}}',
                { value0: filePath }
              )}
              aria-label={t(
                'auto.components.right.sidebar.SourceControl.59654650d3',
                'Clear notes for {{value0}}',
                { value0: filePath }
              )}
            >
              <Trash2 className="size-3" />
            </button>
          </div>
          <ul className="mt-1 space-y-1">
            {list.map((c) => (
              <li
                key={c.id}
                className="group flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/40"
              >
                <button
                  type="button"
                  // Keep copy/delete as siblings of the main target to avoid nested interactive elements.
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left"
                  onClick={() => onOpen(c)}
                  title={t(
                    'auto.components.right.sidebar.SourceControl.0b5b8c234c',
                    'Open {{value0}} ({{value1}})',
                    { value0: c.filePath, value1: getLocalizedDiffCommentLineLabel(c, t) }
                  )}
                  aria-label={t(
                    'auto.components.right.sidebar.SourceControl.3eb9b2805e',
                    'Open note on {{value0}}',
                    { value0: getLocalizedDiffCommentLineLabel(c, t) }
                  )}
                >
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] leading-none tabular-nums text-muted-foreground">
                    {getDiffCommentLineLabel(c, true)}
                  </span>
                  {c.aiReview ? (
                    <span
                      className={cn(
                        'shrink-0 rounded bg-muted/70 px-1 py-0.5 text-[10px] leading-none',
                        aiReviewSeverityClassName(c.aiReview.severity)
                      )}
                    >
                      {`${[c.aiReview.reviewerLabel, ...(c.aiReview.also ?? []).map((entry) => entry.reviewerLabel)].join(', ')} · ${aiReviewSeverityLabel(c.aiReview.severity, t)}`}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-[10px] leading-none text-muted-foreground">
                      {getDiffCommentSource(c) === 'markdown'
                        ? t('auto.components.right.sidebar.SourceControl.94c42b252e', 'MD')
                        : t('auto.components.right.sidebar.SourceControl.c56ba7fa06', 'Diff')}
                    </span>
                  )}
                  {c.sentAt ? (
                    <span className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-[10px] leading-none text-muted-foreground">
                      {t('auto.components.right.sidebar.SourceControl.655633c08a', 'Sent')}
                    </span>
                  ) : null}
                  <span className="block min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-snug text-foreground">
                    {c.aiReview?.title ? (
                      <span className="font-medium">{`${c.aiReview.title}: `}</span>
                    ) : null}
                    {c.body}
                  </span>
                </button>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground can-hover:opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => void handleCopyOne(c)}
                  title={t('auto.components.right.sidebar.SourceControl.1623bf4e19', 'Copy note')}
                  aria-label={t(
                    'auto.components.right.sidebar.SourceControl.c085946bda',
                    'Copy note on line {{value0}}',
                    { value0: c.lineNumber }
                  )}
                >
                  {copiedId === c.id ? <Check className="size-3" /> : <Copy className="size-3" />}
                </button>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground can-hover:opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => onDelete(c.id)}
                  title={t('auto.components.right.sidebar.SourceControl.b656381c18', 'Delete note')}
                  aria-label={t(
                    'auto.components.right.sidebar.SourceControl.c321542ee2',
                    'Delete note on line {{value0}}',
                    { value0: c.lineNumber }
                  )}
                >
                  <Trash className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
