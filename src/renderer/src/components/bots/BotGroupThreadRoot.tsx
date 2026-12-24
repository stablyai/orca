import { useEffect, useMemo, useState } from 'react'
import { CornerUpLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openBotGroupPost } from '@/lib/bot-group-post-target'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupActor } from '../../../../shared/bots/bot-group-room-marks'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { botErrorText } from './bot-presentation'

type RootPost = { postId: string; author: BotGroupActor; text: string; at: number }

/** The message a thread was opened from, as it reads now, above the thread's own posts. */
export function BotGroupThreadRoot({
  group,
  postId,
  runtimeContext,
  scrollMessageToTop
}: {
  group: BotGroup
  postId: string
  runtimeContext: RuntimeFileOperationArgs | null
  scrollMessageToTop: (row: HTMLElement) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { hostId, id: groupId } = group
  const [post, setPost] = useState<RootPost | null>(null)
  useEffect(() => {
    let closed = false
    const read = () =>
      void callBotRpc<{ posts: RootPost[] }>({ hostId }, 'bots.groups.view', { groupId, postId })
        .then(({ posts }) => !closed && setPost(posts[0] ?? null))
        .catch((error: unknown) => console.warn('[bot-groups] could not read a thread root', error))
    read()
    const stop = onBotsChanged(
      (_host, scope) => {
        if (botGroupRoomConcerned(scope, groupId)) {
          read()
        }
      },
      hostId,
      { kinds: ['groups'] }
    )
    return () => {
      closed = true
      stop()
    }
  }, [hostId, groupId, postId])
  const id = post?.postId
  const text = post?.text
  const row = useMemo<NativeChatMessage | null>(
    () =>
      id === undefined || text === undefined
        ? null
        : {
            id: `thread-root:${id}`,
            role: 'assistant',
            blocks: [{ type: 'text', text }],
            timestamp: null,
            source: 'transcript'
          },
    [id, text]
  )
  if (!post || !row) {
    return null
  }
  return (
    <section
      data-group-thread-root={postId}
      className="space-y-2 border-b border-border pb-4 text-chat-foreground"
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {post.author.id === null ? t('bots.groups.post.you', 'You') : post.author.name}
        </span>
        <Button
          variant="ghost"
          size="xs"
          onClick={() =>
            void openBotGroupPost({ groupId, postId }, group).catch((error: unknown) =>
              toast.error(botErrorText(error))
            )
          }
        >
          <CornerUpLeft className="size-3.5" />
          {t('bots.groups.thread.root', 'Show in {{name}}', { name: group.name })}
        </Button>
      </div>
      <MessageRow
        message={row}
        expandSignal={false}
        runtimeContext={runtimeContext}
        onScrollMessageToTop={scrollMessageToTop}
      />
    </section>
  )
}
