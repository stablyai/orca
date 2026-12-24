import { Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getPrCommentAudienceFilters } from '@/lib/source-control/review/comments/pr-comment-audience-labels'
import type { PRCommentAudienceFilter } from '../../../../../../shared/source-control/review-comments/pr-comment-audience'
import type { PRCommentPresentationClasses } from './pr-comment-presentation'
import {
  getPRCommentsListDisplayModeLabel,
  PR_COMMENT_LIST_DISPLAY_MODES,
  type PRCommentsListDisplayMode
} from './use-comments-list-state'

export function CommentsSendToAiActions({
  reviewKind,
  loading,
  disabled,
  disabledReason,
  onSend,
  onClearQueue
}: {
  reviewKind: 'PR' | 'MR'
  loading: boolean
  disabled?: boolean
  disabledReason?: string
  onSend: () => void
  /** Set only while comments are queued. */
  onClearQueue?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const sendLabel = t(
    'auto.components.right.sidebar.checks.panel.content.d7a2f9c401',
    'Send unresolved {{value0}} comments',
    { value0: reviewKind }
  )
  const clearLabel = t(
    'auto.components.right.sidebar.checks.panel.content.a6de3e5a20',
    'Clear queued comments'
  )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" aria-disabled={loading || disabled || undefined}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              aria-label={sendLabel}
              aria-description={disabled ? disabledReason : undefined}
              disabled={loading || disabled}
              onClick={onSend}
            >
              <Sparkles className="size-3" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {disabled && disabledReason ? disabledReason : sendLabel}
        </TooltipContent>
      </Tooltip>
      {onClearQueue && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              aria-label={clearLabel}
              onClick={onClearQueue}
            >
              <X className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {clearLabel}
          </TooltipContent>
        </Tooltip>
      )}
    </>
  )
}

export function CommentsDisplayMenu({
  displayMode,
  onDisplayModeChange
}: {
  displayMode: PRCommentsListDisplayMode
  onDisplayModeChange: (mode: PRCommentsListDisplayMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          aria-label={t(
            'auto.components.right.sidebar.checks.panel.content.f5cf324efa',
            'Comment display options'
          )}
        >
          <SlidersHorizontal className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="bottom" sideOffset={6}>
        <DropdownMenuLabel>
          {t('auto.components.right.sidebar.checks.panel.content.5e6e5a13fa', 'View')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={displayMode}
          onValueChange={(value) => onDisplayModeChange(value as PRCommentsListDisplayMode)}
        >
          {PR_COMMENT_LIST_DISPLAY_MODES.map((mode) => (
            <DropdownMenuRadioItem key={mode} value={mode}>
              {getPRCommentsListDisplayModeLabel(mode, t)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AddCommentButton({
  startsConversation,
  disabled,
  disabledReason,
  onClick
}: {
  startsConversation: boolean
  disabled?: boolean
  disabledReason?: string
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = startsConversation
    ? t('auto.components.right.sidebar.checks.panel.content.7440d09d2c', 'Start conversation')
    : t('auto.components.right.sidebar.checks.panel.content.2b2be92919', 'Add comment')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex" aria-disabled={disabled || undefined}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            aria-description={disabled ? disabledReason : undefined}
            disabled={disabled}
            className="text-muted-foreground hover:text-foreground"
            onClick={onClick}
          >
            <Plus className="size-3" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {disabled && disabledReason ? disabledReason : label}
      </TooltipContent>
    </Tooltip>
  )
}

export function CommentAudienceTabs({
  presentation,
  selected,
  counts,
  onSelect
}: {
  presentation: PRCommentPresentationClasses
  selected: PRCommentAudienceFilter
  counts: Record<PRCommentAudienceFilter, number>
  onSelect: (filter: PRCommentAudienceFilter) => void
}): React.JSX.Element {
  return (
    <div className={presentation.audienceTabs}>
      {getPrCommentAudienceFilters().map((filter) => {
        const isActive = selected === filter.value
        return (
          <button
            key={filter.value}
            type="button"
            className={cn(presentation.audienceTab, isActive && presentation.audienceTabActive)}
            aria-pressed={isActive}
            onClick={() => onSelect(filter.value)}
          >
            <span>{filter.label}</span>
            <span className="tabular-nums">{counts[filter.value]}</span>
          </button>
        )
      })}
    </div>
  )
}
