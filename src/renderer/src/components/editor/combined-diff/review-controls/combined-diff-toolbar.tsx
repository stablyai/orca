import type React from 'react'
import { Columns2, GitCompareArrows, PanelLeftOpen, Rows2, Space, WrapText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { HorizontalCollapse } from '@/components/ui/collapse'
import { useAppStore } from '@/store'
import { editorViewTab } from '@/store/slices/editor/tabs/editor-view-placement'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import {
  diffCommentOwnerHostId,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { DiffNotesSendMenu } from '../../diff/review/DiffNotesSendMenu'
import { SendNotesSlot } from '../../review-note-delivery/SendNotesButton'
import { AiReviewButton } from '@/components/ai-review/AiReviewButton'

function changedFilesSummary(
  count: number,
  baseRef: string | null,
  compareRef: string | null,
  t: Translate = translate
): string {
  if (baseRef !== null) {
    return t(
      'auto.components.editor.CombinedDiffViewer.changedFilesVs',
      '{{count}} changed files vs {{baseRef}}',
      { count, baseRef, defaultValue_one: '{{count}} changed file vs {{baseRef}}' }
    )
  }
  if (compareRef !== null) {
    return t(
      'auto.components.editor.CombinedDiffViewer.changedFilesIn',
      '{{count}} changed files in {{compareRef}}',
      { count, compareRef, defaultValue_one: '{{count}} changed file in {{compareRef}}' }
    )
  }
  return t('auto.components.editor.CombinedDiffViewer.changedFiles', '{{count}} changed files', {
    count,
    defaultValue_one: '{{count}} changed file'
  })
}

function StableToggleLabel({
  label,
  alternateLabel,
  className
}: {
  label: string
  alternateLabel: string
  className?: string
}): React.JSX.Element {
  return (
    <span className={cn('inline-grid text-center', className)}>
      <span className="col-start-1 row-start-1">{label}</span>
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 select-none">
        {alternateLabel}
      </span>
    </span>
  )
}

function DiffViewButton({
  label,
  alternateLabel,
  icon,
  onClick,
  pressed
}: {
  label: string
  alternateLabel?: string
  icon: React.ReactNode
  onClick: () => void
  pressed?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs-tight"
          variant={pressed ? 'secondary' : 'outline'}
          className="h-auto min-h-6 min-w-6 max-w-full whitespace-normal"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          {icon}
          {alternateLabel ? (
            <StableToggleLabel
              label={label}
              alternateLabel={alternateLabel}
              className="@max-[412px]/diff-toolbar:hidden"
            />
          ) : (
            <span className="@max-[412px]/diff-toolbar:hidden">{label}</span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

export function CombinedDiffToolbar({
  activeGroupId,
  allSectionsCollapsed,
  branchCompare,
  commitCompare,
  commentOwner,
  diffCommentsForWorktree,
  diffShowWhitespace,
  diffWordWrap,
  file,
  viewStateScopeId,
  fileTreeCollapsed,
  isAllMode,
  isBranchMode,
  isCommitMode,
  onOpenAlternateDiff,
  onShowFileTree,
  sectionCount,
  setAllSectionsCollapsed,
  sideBySide,
  toggleDiffShowWhitespace,
  toggleDiffWordWrap,
  toggleSideBySide
}: {
  activeGroupId: string | undefined
  allSectionsCollapsed: boolean
  branchCompare: NonNullable<OpenFile['branchCompare']> | null
  commitCompare: NonNullable<OpenFile['commitCompare']> | null
  commentOwner: DiffCommentOwner | null
  diffCommentsForWorktree: DiffComment[]
  diffShowWhitespace: boolean | undefined
  diffWordWrap: boolean | undefined
  file: OpenFile
  viewStateScopeId?: string
  fileTreeCollapsed: boolean
  isAllMode: boolean
  isBranchMode: boolean
  isCommitMode: boolean
  onOpenAlternateDiff: () => void
  onShowFileTree: () => void
  sectionCount: number
  setAllSectionsCollapsed: (collapsed: boolean) => void
  sideBySide: boolean
  toggleDiffShowWhitespace: () => void
  toggleDiffWordWrap: () => void
  toggleSideBySide: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openRequestTabId = useAppStore((s) => editorViewTab(s, file.id, viewStateScopeId)?.id)
  const hasSections = sectionCount > 0
  const summary = changedFilesSummary(
    sectionCount,
    (isAllMode || isBranchMode) && branchCompare ? branchCompare.baseRef : null,
    isCommitMode && commitCompare ? commitCompare.compareRef : null,
    t
  )
  const alternate =
    file.combinedAlternate?.source === 'combined-branch'
      ? t('auto.components.editor.CombinedDiffViewer.3d909843bb', 'Open Branch Diff')
      : t('auto.components.editor.CombinedDiffViewer.982d14bfa5', 'Open All Changes')
  return (
    <div
      className={cn(
        '@container/diff-toolbar shrink-0 border-b border-border bg-background/50',
        !hasSections && 'hidden has-[[data-send-notes-slot]_button]:block'
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5 [overflow-wrap:anywhere]">
        <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
          <HorizontalCollapse
            open={hasSections && fileTreeCollapsed}
            innerClassName="flex items-center"
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.editor.CombinedDiffViewer.b6c3b84476',
                    'Show file tree'
                  )}
                  onClick={onShowFileTree}
                >
                  <PanelLeftOpen className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {t('auto.components.editor.CombinedDiffViewer.b6c3b84476', 'Show file tree')}
              </TooltipContent>
            </Tooltip>
          </HorizontalCollapse>
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={summary}>
            {summary}
          </span>
          <SendNotesSlot className="ml-1">
            <DiffNotesSendMenu
              owner={commentOwner}
              worktreeId={file.worktreeId}
              groupId={activeGroupId ?? file.worktreeId}
              comments={diffCommentsForWorktree}
              align="start"
              batch={{ flush: hasSections }}
              openRequestTabId={openRequestTabId}
            />
          </SendNotesSlot>
        </div>
        {hasSections && !isCommitMode && (
          <AiReviewButton
            worktreeId={file.worktreeId}
            branchBaseRef={branchCompare?.baseRef ?? null}
            preferBranch={isBranchMode}
            executionHostId={
              commentOwner ? diffCommentOwnerHostId(commentOwner) : file.sourceControlOwnerHostId
            }
          />
        )}
        {hasSections && file.combinedAlternate && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                className="h-auto min-h-6 max-w-full whitespace-normal"
                aria-label={alternate}
                onClick={onOpenAlternateDiff}
              >
                <GitCompareArrows className="size-3.5 @min-[352px]/diff-toolbar:hidden" />
                <span className="@max-[352px]/diff-toolbar:hidden">{alternate}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{alternate}</TooltipContent>
          </Tooltip>
        )}
        {hasSections && (
          <div className="flex max-w-full flex-wrap items-center gap-1.5 @max-[450px]/diff-toolbar:gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              className="h-auto min-h-6 max-w-full whitespace-normal"
              onClick={() => setAllSectionsCollapsed(!allSectionsCollapsed)}
            >
              <StableToggleLabel
                label={
                  allSectionsCollapsed
                    ? t('auto.components.editor.CombinedDiffViewer.19c45cfdc0', 'Expand All')
                    : t('auto.components.editor.CombinedDiffViewer.ea08dae15b', 'Collapse All')
                }
                alternateLabel={
                  allSectionsCollapsed
                    ? t('auto.components.editor.CombinedDiffViewer.ea08dae15b', 'Collapse All')
                    : t('auto.components.editor.CombinedDiffViewer.19c45cfdc0', 'Expand All')
                }
              />
            </Button>
            <DiffViewButton
              label={
                sideBySide
                  ? t('auto.components.editor.CombinedDiffViewer.f786fd54e1', 'Inline')
                  : t('auto.components.editor.CombinedDiffViewer.ec5053c7f5', 'Side by Side')
              }
              alternateLabel={
                sideBySide
                  ? t('auto.components.editor.CombinedDiffViewer.ec5053c7f5', 'Side by Side')
                  : t('auto.components.editor.CombinedDiffViewer.f786fd54e1', 'Inline')
              }
              icon={sideBySide ? <Rows2 className="size-3.5" /> : <Columns2 className="size-3.5" />}
              onClick={toggleSideBySide}
            />
            <DiffViewButton
              label={
                diffWordWrap === true
                  ? t('auto.components.editor.CombinedDiffViewer.a4420ca1f7', 'Wrap On')
                  : t('auto.components.editor.CombinedDiffViewer.dde325ddfe', 'Wrap Off')
              }
              alternateLabel={
                diffWordWrap === true
                  ? t('auto.components.editor.CombinedDiffViewer.dde325ddfe', 'Wrap Off')
                  : t('auto.components.editor.CombinedDiffViewer.a4420ca1f7', 'Wrap On')
              }
              icon={<WrapText className="size-3.5" />}
              pressed={diffWordWrap === true}
              onClick={toggleDiffWordWrap}
            />
            <DiffViewButton
              label={
                diffShowWhitespace === true
                  ? t('auto.components.editor.CombinedDiffViewer.2e91bc89d1', 'Whitespace On')
                  : t('auto.components.editor.CombinedDiffViewer.2bf19c54ad', 'Whitespace Off')
              }
              alternateLabel={
                diffShowWhitespace === true
                  ? t('auto.components.editor.CombinedDiffViewer.2bf19c54ad', 'Whitespace Off')
                  : t('auto.components.editor.CombinedDiffViewer.2e91bc89d1', 'Whitespace On')
              }
              icon={<Space className="size-3.5" />}
              pressed={diffShowWhitespace === true}
              onClick={toggleDiffShowWhitespace}
            />
          </div>
        )}
      </div>
    </div>
  )
}
