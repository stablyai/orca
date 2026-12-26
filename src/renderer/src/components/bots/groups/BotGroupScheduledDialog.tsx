import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotGroupScheduledPost } from '#shared/bots/groups/bot-group-room-marks'
import { botErrorText } from '../core/bot-presentation'

/** Every message the group's rooms hold for later, each removable. */
export function BotGroupScheduledDialog({
  group,
  onClose
}: {
  group: BotGroup
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { hostId, id: groupId } = group
  const [posts, setPosts] = useState<BotGroupScheduledPost[] | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const error = removeError ?? readError
  useEffect(() => {
    let closed = false
    const read = () =>
      void callBotRpc<{ posts: BotGroupScheduledPost[] }>({ hostId }, 'bots.groups.scheduled', {
        groupId
      })
        .then((result) => {
          if (!closed) {
            setPosts(result.posts)
            setReadError(null)
          }
        })
        .catch((failure: unknown) => !closed && setReadError(botErrorText(failure)))
    read()
    const stop = onBotsChanged(read, hostId, { kinds: ['groups'] })
    return () => {
      closed = true
      stop()
    }
  }, [hostId, groupId])
  const remove = (postId: string) =>
    void callBotRpc({ hostId }, 'bots.groups.unschedule', { groupId, postId }).then(
      () => setRemoveError(null),
      (failure: unknown) => setRemoveError(botErrorText(failure))
    )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t('bots.groups.schedule.open', 'Scheduled messages')}</DialogTitle>
          <DialogDescription>
            {posts?.length === 0
              ? t(
                  'bots.groups.schedule.none',
                  'Nothing is waiting. To add one, write a message and select the arrow beside Send.'
                )
              : t(
                  'bots.groups.schedule.closedNote',
                  'If Orca is closed then, it sends when Orca next opens.'
                )}
          </DialogDescription>
        </DialogHeader>
        {posts?.length ? (
          <ul className="scrollbar-sleek max-h-80 space-y-3 overflow-y-auto">
            {posts.map((post) => (
              <li key={post.id} className="flex items-start gap-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 [overflow-wrap:anywhere]">{post.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      post.author.id === null ? t('bots.groups.post.you', 'You') : post.author.name,
                      botGroupRoomLabel(group, post.threadId),
                      new Date(post.dueAt).toLocaleString(intlLocale, {
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })
                    ].join(' · ')}
                  </p>
                  {post.error ? (
                    <p className="text-xs text-destructive">
                      {t('bots.groups.schedule.failed', 'Not sent: {{reason}}', {
                        reason: post.error
                      })}
                    </p>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('bots.groups.schedule.remove', 'Remove scheduled message')}
                  onClick={() => remove(post.id)}
                >
                  <X className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
