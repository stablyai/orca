import { useEffect, useMemo, useState } from 'react'
import { CornerUpLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openBotGroupPost } from '@/lib/bot-group-post-target'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botGroupRoomConcerned } from '../../../../../shared/bots/core/bot-change-scope'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupActor } from '../../../../../shared/bots/groups/bot-group-room-marks'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatLinkProviders } from '../../native-chat/links/actions/NativeChatLinkProviders'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { botErrorText } from '../core/bot-presentation'
import { BotGroupTranscriptOwner, type useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import { useBotGroupMemberLinks, type BotGroupRoomLinks } from './use-bot-group-room-links'

type FileContexts = ReturnType<typeof useBotGroupFileContexts>

type RootPost = { postId: string; author: BotGroupActor; text: string; at: number }

/** The message a thread was opened from, as it reads now, above the thread's own posts. */
export function BotGroupThreadRoot({
  group,
  postId,
  tabId,
  isVisible,
  roomContext,
  fileContexts,
  roomLinks,
  scrollMessageToTop
}: {
  group: BotGroup
  postId: string
  tabId: string
  isVisible: boolean
  roomContext: Parameters<typeof BotGroupTranscriptOwner>[0]['context']
  fileContexts: FileContexts
  roomLinks: BotGroupRoomLinks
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
  // A bot's file paths are relative to its own folder, not the room's.
  const authorId = post?.author.id
  const files = authorId ? (fileContexts.get(authorId) ?? null) : roomContext
  const memberLinks = useBotGroupMemberLinks(files?.fileLinkContext ?? null, roomLinks)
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
      data-group-bot={authorId ?? undefined}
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
      <BotGroupTranscriptOwner context={files} sessionId={null} tabId={tabId} isVisible={isVisible}>
        <NativeChatLinkProviders links={memberLinks}>
          <MessageRow
            message={row}
            expandSignal={false}
            runtimeContext={files?.runtimeContext ?? null}
            onScrollMessageToTop={scrollMessageToTop}
          />
        </NativeChatLinkProviders>
      </BotGroupTranscriptOwner>
    </section>
  )
}
