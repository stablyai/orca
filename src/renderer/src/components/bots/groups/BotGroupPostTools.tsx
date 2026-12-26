// What sits with one post in a group room: its reactions and "edited", and on hover its actions.
import { Suspense, useContext, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Link, MessageSquare, Pencil, SmilePlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBotGroupPostLink } from '#shared/bots/groups/bot-group-post-link'
import { BOT_GROUP_QUICK_REACTIONS } from '#shared/bots/groups/bot-group-room-marks'
import { BotGroupMarksContext } from './use-bot-group-marks'

const LazyEditDialog = lazy(() =>
  import('./BotGroupEditPostDialog').then((module) => ({ default: module.BotGroupEditPostDialog }))
)

function PostAction({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** React, copy link and, on the owner's own words, edit. */
export function BotGroupPostActions({
  postId,
  editText,
  opensThread = true,
  className
}: {
  postId: string
  /** False on a turn that ended with no reply, which a thread can't lead with. */
  opensThread?: boolean
  /** The owner's own post as it was sent; absent, no edit is offered. */
  editText?: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const marks = useContext(BotGroupMarksContext)
  const [picking, setPicking] = useState(false)
  const [editing, setEditing] = useState(false)
  if (!marks) {
    return null
  }
  const { groupId, threadId } = marks
  const reactLabel = t('bots.groups.post.react', 'Add reaction')
  const copyLink = () =>
    void window.api.ui
      .writeClipboardText(formatBotGroupPostLink({ groupId, threadId, postId }))
      .then(() => toast.success(t('bots.groups.post.linkCopied', 'Link copied')))
      .catch(() => toast.error(t('bots.groups.post.linkNotCopied', 'Couldn’t copy the link.')))
  return (
    <div
      data-native-chat-find-skip
      className={cn('flex items-center gap-0.5', picking && 'opacity-100!', className)}
    >
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={reactLabel} title={reactLabel}>
            <SmilePlus className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="center" side="top" className="w-auto">
          <div className="flex gap-0.5 p-1">
            {BOT_GROUP_QUICK_REACTIONS.map((emoji) => (
              <Button
                key={emoji}
                variant="ghost"
                size="icon-sm"
                aria-label={emoji}
                onClick={() => {
                  setPicking(false)
                  marks.react(postId, emoji)
                }}
              >
                {emoji}
              </Button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      {marks.openThread && opensThread ? (
        <PostAction
          label={t('bots.groups.post.thread', 'Reply in thread')}
          onClick={() => marks.openThread?.(postId)}
        >
          <MessageSquare className="size-3.5" />
        </PostAction>
      ) : null}
      <PostAction label={t('bots.groups.post.copyLink', 'Copy link')} onClick={copyLink}>
        <Link className="size-3.5" />
      </PostAction>
      {editText === undefined ? null : (
        <PostAction label={t('bots.groups.post.edit', 'Edit')} onClick={() => setEditing(true)}>
          <Pencil className="size-3.5" />
        </PostAction>
      )}
      {editing && editText !== undefined ? (
        <Suspense fallback={null}>
          <LazyEditDialog
            text={marks.byPost.get(postId)?.edit?.text ?? editText}
            onSave={(text) => marks.edit(postId, text)}
            onClose={() => setEditing(false)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

/** The post's reactions and whether it was edited; nothing on a plain post. */
export function BotGroupPostMarks({
  postId,
  className
}: {
  postId: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const marks = useContext(BotGroupMarksContext)
  const mark = marks?.byPost.get(postId)
  const intlLocale = useIntlLocale()
  const thread = mark?.thread?.replies ? mark.thread : null
  if (!marks || !mark || (mark.reactions.length === 0 && !mark.edit && !thread)) {
    return null
  }
  return (
    <div
      data-native-chat-find-skip
      className={cn('flex flex-wrap items-center gap-1 pt-1', className)}
    >
      {thread ? (
        <button
          type="button"
          className="flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => marks.openThread?.(postId)}
        >
          <MessageSquare className="size-3.5" />
          {t('bots.groups.post.replies', '{{count}} replies', {
            count: thread.replies,
            defaultValue_one: '{{count}} reply'
          })}
        </button>
      ) : null}
      {mark.reactions.map(({ emoji, by }) => {
        const mine = by.some((actor) => actor.id === null)
        const names = by
          .map((actor) => (actor.id === null ? t('bots.groups.post.you', 'You') : actor.name))
          .join(', ')
        return (
          <Tooltip key={emoji}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={mine}
                aria-label={`${emoji} ${names}`}
                className={cn(
                  'flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  mine && 'bg-accent'
                )}
                onClick={() => marks.react(postId, emoji)}
              >
                <span>{emoji}</span>
                <span className="tabular-nums">{by.length}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {names}
            </TooltipContent>
          </Tooltip>
        )
      })}
      {mark.edit ? (
        <span
          className="text-xs text-chat-foreground-faint"
          title={new Date(mark.edit.at).toLocaleString(intlLocale)}
        >
          {t('bots.groups.post.edited', 'Edited')}
        </span>
      ) : null}
    </div>
  )
}
