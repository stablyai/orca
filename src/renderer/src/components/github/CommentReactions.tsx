import React from 'react'
import { createPortal } from 'react-dom'
import { SmilePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { GITHUB_REACTION_ORDER } from '@/lib/source-control/review/comments/pr-comment-reactions'
import type { GitHubReaction, GitHubReactionContent } from '#shared/github/comments/comment-types'
import { GITHUB_REACTION_EMOJI } from '#shared/github/comments/reaction-emoji'

function reactionLabel(content: GitHubReactionContent, t: Translate = translate): string {
  switch (content) {
    case '+1':
      return t('auto.components.github.CommentReactions.reaction.thumbsUp', 'thumbs up')
    case '-1':
      return t('auto.components.github.CommentReactions.reaction.thumbsDown', 'thumbs down')
    case 'laugh':
      return t('auto.components.github.CommentReactions.reaction.laugh', 'laugh')
    case 'confused':
      return t('auto.components.github.CommentReactions.reaction.confused', 'confused')
    case 'heart':
      return t('auto.components.github.CommentReactions.reaction.heart', 'heart')
    case 'hooray':
      return t('auto.components.github.CommentReactions.reaction.hooray', 'hooray')
    case 'rocket':
      return t('auto.components.github.CommentReactions.reaction.rocket', 'rocket')
    case 'eyes':
      return t('auto.components.github.CommentReactions.reaction.eyes', 'eyes')
  }
}

function reactionCountLabel(count: number, reaction: string, t: Translate = translate): string {
  return t('auto.components.GitHubItemDialog.reactionCount', '{{count}} {{reaction}} reactions', {
    count,
    reaction,
    defaultValue_one: '{{count}} {{reaction}} reaction'
  })
}

function PickerTooltip(props: { slot?: Element | null; children: React.ReactNode }) {
  const tooltip = props.slot === null ? null : <Tooltip>{props.children}</Tooltip>
  return props.slot ? createPortal(tooltip, props.slot) : tooltip
}

export function CommentReactions({
  reactions,
  className,
  pickerSlot,
  onReactionChange
}: {
  reactions?: GitHubReaction[]
  className?: string
  /** Draws the Add reaction button there instead of after the counts; null until it mounts. */
  pickerSlot?: Element | null
  onReactionChange?: (
    content: GitHubReactionContent,
    reacted: boolean
  ) => Promise<boolean> | boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const visibleReactions = (reactions ?? []).filter((reaction) => reaction.count > 0)
  const addReactionButtonRef = React.useRef<HTMLButtonElement>(null)
  const pickerGroupRef = React.useRef<HTMLDivElement>(null)
  const mutationPendingRef = React.useRef(false)
  const [open, setOpen] = React.useState(false)
  const [pendingContent, setPendingContent] = React.useState<GitHubReactionContent | null>(null)
  if (visibleReactions.length === 0 && !onReactionChange) {
    return null
  }

  const changeReaction = async (
    content: GitHubReactionContent,
    reacted: boolean,
    closePicker: boolean,
    focusTriggerAfterChange = false
  ): Promise<void> => {
    if (!onReactionChange || mutationPendingRef.current) {
      return
    }
    mutationPendingRef.current = true
    setPendingContent(content)
    if (focusTriggerAfterChange) {
      addReactionButtonRef.current?.focus()
    }
    try {
      const changed = await onReactionChange(content, reacted)
      if (changed && closePicker) {
        setOpen(false)
      }
    } finally {
      mutationPendingRef.current = false
      setPendingContent(null)
    }
  }

  const pickerLabel = t('auto.components.github.CommentReactions.addReaction', 'Add reaction')

  return (
    <div className={cn('mt-2 flex flex-wrap items-center gap-1.5', className)}>
      {visibleReactions.map((reaction) => (
        <React.Fragment key={reaction.content}>
          {onReactionChange ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-disabled={pendingContent !== null}
              className={cn(
                'h-6 gap-1 rounded-full px-2 text-[12px] font-normal',
                reaction.viewerHasReacted && 'border-ring bg-accent text-accent-foreground'
              )}
              aria-pressed={Boolean(reaction.viewerHasReacted)}
              aria-label={reactionCountLabel(reaction.count, reactionLabel(reaction.content, t), t)}
              onClick={() =>
                void changeReaction(
                  reaction.content,
                  !reaction.viewerHasReacted,
                  false,
                  Boolean(reaction.viewerHasReacted && reaction.count === 1)
                )
              }
            >
              <span aria-hidden="true">{GITHUB_REACTION_EMOJI[reaction.content]}</span>
              <span className="tabular-nums">{reaction.count}</span>
            </Button>
          ) : (
            <span
              className="inline-flex h-6 items-center gap-1 rounded-full border border-border/60 bg-muted/35 px-2 text-[12px] leading-none text-foreground"
              aria-label={reactionCountLabel(reaction.count, reactionLabel(reaction.content, t), t)}
            >
              <span aria-hidden="true">{GITHUB_REACTION_EMOJI[reaction.content]}</span>
              <span className="tabular-nums">{reaction.count}</span>
            </span>
          )}
        </React.Fragment>
      ))}
      {onReactionChange ? (
        <Popover open={open} onOpenChange={(nextOpen) => !pendingContent && setOpen(nextOpen)}>
          <PickerTooltip slot={pickerSlot}>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  ref={addReactionButtonRef}
                  type="button"
                  variant={pickerSlot ? 'muted-field-icon' : 'ghost'}
                  size="icon-xs"
                  aria-disabled={pendingContent !== null}
                  className={pickerSlot ? undefined : 'text-muted-foreground hover:text-foreground'}
                  aria-label={pickerLabel}
                >
                  <SmilePlus className={pickerSlot ? 'size-4' : 'size-3.5'} />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {pickerLabel}
            </TooltipContent>
          </PickerTooltip>
          <PopoverContent
            align="start"
            side="top"
            sideOffset={6}
            className="w-auto p-1.5"
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              pickerGroupRef.current?.focus()
            }}
          >
            <div
              ref={pickerGroupRef}
              className="grid grid-cols-4 gap-1"
              aria-label={pickerLabel}
              role="group"
              tabIndex={-1}
            >
              {GITHUB_REACTION_ORDER.map((content) => {
                const reaction = reactions?.find((candidate) => candidate.content === content)
                const reacted = Boolean(reaction?.viewerHasReacted)
                return (
                  <Button
                    key={content}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-disabled={pendingContent !== null}
                    className={cn('text-lg', reacted && 'bg-accent text-accent-foreground')}
                    aria-label={
                      reacted
                        ? t(
                            'auto.components.github.CommentReactions.removeNamedReaction',
                            'Remove {{value0}} reaction',
                            { value0: reactionLabel(content, t) }
                          )
                        : t(
                            'auto.components.github.CommentReactions.addNamedReaction',
                            'Add {{value0}} reaction',
                            { value0: reactionLabel(content, t) }
                          )
                    }
                    aria-pressed={reacted}
                    onClick={() => void changeReaction(content, !reacted, true)}
                  >
                    <span aria-hidden="true">{GITHUB_REACTION_EMOJI[content]}</span>
                  </Button>
                )
              })}
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  )
}
