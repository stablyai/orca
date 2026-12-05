import { useDiffCommentView } from '@/components/diff-comments/use-diff-comment-owner'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import React, { useCallback, useMemo } from 'react'
import { Check, ChevronDown, Copy, MessageSquare, MoreHorizontal, Trash2 } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatDiffComments } from '../../../../../../shared/file-review/diff-comments-format'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import {
  NotesSendMenu,
  type NotesSendMenuScope
} from '@/components/editor/review-note-delivery/NotesSendMenu'
import { SendNotesSlot } from '@/components/editor/review-note-delivery/SendNotesButton'
import type { PendingDiffCommentsClear } from './diff-comments-clear-dialog-state'
import { DiffCommentsInlineList } from './diff-comments-list'

export function SourceControlNotesShelf({
  activeWorktreeId,
  diffCommentsForActive,
  diffCommentCount,
  diffCommentsExpanded,
  setDiffCommentsExpanded,
  diffCommentsCopied,
  handleCopyDiffComments,
  setPendingDiffCommentsClear,
  deleteDiffComment,
  handleOpenComment
}: {
  activeWorktreeId: string
  diffCommentsForActive: DiffComment[]
  diffCommentCount: number
  diffCommentsExpanded: boolean
  setDiffCommentsExpanded: React.Dispatch<React.SetStateAction<boolean>>
  diffCommentsCopied: boolean
  handleCopyDiffComments: () => Promise<void>
  setPendingDiffCommentsClear: React.Dispatch<React.SetStateAction<PendingDiffCommentsClear | null>>
  deleteDiffComment: AppState['deleteDiffComment']
  handleOpenComment: (comment: DiffComment) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { owner } = useDiffCommentView(activeWorktreeId, 'selection')
  const unsentNotes = useMemo(
    () => diffCommentsForActive.filter((comment) => !comment.sentAt),
    [diffCommentsForActive]
  )
  const sendGroupId = useAppStore(
    (s) => s.activeGroupIdByWorktree[activeWorktreeId] ?? activeWorktreeId
  )
  const sendScopeLabel = t(
    'auto.components.right.sidebar.source.control.notes.notes.shelf.380a282be1',
    'All unsent notes'
  )
  const sendScopes = useMemo<NotesSendMenuScope<DiffComment>[]>(
    () => [
      {
        id: 'all',
        label: sendScopeLabel,
        notes: unsentNotes,
        formatPrompt: formatDiffComments
      }
    ],
    [sendScopeLabel, unsentNotes]
  )
  const markNotesDelivered = useCallback(
    (notes: readonly DiffComment[]) => {
      if (owner) {
        void useAppStore.getState().clearDeliveredDiffComments(owner, notes)
      }
    },
    [owner]
  )
  return (
    <div className="border-b border-border">
      <div className="flex items-center gap-1 pl-3 pr-2 py-1.5">
        <button
          type="button"
          className="flex shrink-0 items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground transition-colors"
          onClick={() => setDiffCommentsExpanded((prev) => !prev)}
          aria-expanded={diffCommentsExpanded}
          title={
            diffCommentsExpanded
              ? t('auto.components.right.sidebar.SourceControl.d13edef890', 'Collapse notes')
              : t('auto.components.right.sidebar.SourceControl.72f2bea3f4', 'Expand notes')
          }
        >
          <MessageSquare className="size-3.5 shrink-0" />
          <span>{t('auto.components.right.sidebar.SourceControl.cc474e0b8c', 'Notes')}</span>
          {diffCommentCount > 0 && (
            <span className="text-[11px] leading-none text-muted-foreground tabular-nums">
              {diffCommentCount}
            </span>
          )}
          <ChevronDown
            className={cn(
              'size-3 shrink-0 transition-transform',
              !diffCommentsExpanded && '-rotate-90'
            )}
          />
        </button>
        <SendNotesSlot className="ml-1">
          {diffCommentCount > 0 && (
            <NotesSendMenu
              owner={owner}
              worktreeId={activeWorktreeId}
              groupId={sendGroupId}
              modeIdParts={['diff-notes', activeWorktreeId, sendGroupId, 'notes-shelf']}
              scopes={sendScopes}
              defaultScopeId="all"
              align="end"
              batchTrigger={{ size: 'sm' }}
              onDelivered={markNotesDelivered}
            />
          )}
        </SendNotesSlot>
        <div className="flex shrink-0 items-center gap-1.5">
          {diffCommentCount > 0 && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() => void handleCopyDiffComments()}
                    aria-label={t(
                      'auto.components.right.sidebar.SourceControl.3baf6c77b4',
                      'Copy all notes to clipboard'
                    )}
                  >
                    {diffCommentsCopied ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {t('auto.components.right.sidebar.SourceControl.eae2d051af', 'Copy all notes')}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          <DropdownMenu>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      aria-label={t(
                        'auto.components.right.sidebar.SourceControl.2fe2a67580',
                        'More note actions'
                      )}
                    >
                      <MoreHorizontal className="size-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {t('auto.components.right.sidebar.SourceControl.2fe2a67580', 'More note actions')}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                disabled={diffCommentCount === 0}
                onSelect={() => {
                  if (!owner || !activeWorktreeId || diffCommentCount === 0) {
                    return
                  }
                  setPendingDiffCommentsClear({
                    kind: 'all',
                    worktreeId: activeWorktreeId,
                    owner,
                    ids: diffCommentsForActive.map((comment) => comment.id)
                  })
                }}
              >
                <Trash2 className="size-3.5" />
                {t('auto.components.right.sidebar.SourceControl.1406954883', 'Clear all notes...')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {diffCommentsExpanded && (
        <DiffCommentsInlineList
          comments={diffCommentsForActive}
          onDelete={(id) => void (owner && deleteDiffComment(owner, id))}
          onOpen={(comment) => handleOpenComment(comment)}
          onClearFile={(filePath) =>
            owner &&
            setPendingDiffCommentsClear({
              kind: 'file',
              owner,
              worktreeId: activeWorktreeId,
              filePath,
              ids: diffCommentsForActive
                .filter((comment) => comment.filePath === filePath)
                .map((comment) => comment.id)
            })
          }
        />
      )}
    </div>
  )
}
