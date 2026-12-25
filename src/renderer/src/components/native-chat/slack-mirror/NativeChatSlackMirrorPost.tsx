// An Orca-typed message's post to its chat's Slack thread: the "You · Slack" tag once posted (just
// "Slack" beside another person's sender tag), a muted line while posting, Retry or Dismiss on failure.
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { useTranslate } from '@/i18n/use-translate'
import type { SlackMirrorPost } from '../../../../../shared/connectors/external-conversation-link'
import {
  conversationMirrorPostLine,
  conversationMirrorPostedAsker,
  conversationMirrorView
} from '../../../../../shared/connectors/conversation-mirror-presentation'
import { NativeChatConnectorAskerTag } from '../NativeChatConnectorAskerTag'
import { useNativeChatSlackMirrorContext } from './native-chat-slack-mirror'
import { useSlackMirrorCopy } from './NativeChatSlackMirrorItem'

/** The message's post, when the chat posts to a Slack thread and this message went (or is going). */
export function useNativeChatSlackMirrorPost(itemId: string): SlackMirrorPost | undefined {
  return useNativeChatSlackMirrorContext()?.link.mirrorPosts?.[itemId]
}

export function NativeChatSlackMirrorTag({
  nameless = false
}: {
  nameless?: boolean
}): React.JSX.Element | null {
  const mirror = useNativeChatSlackMirrorContext()
  const say = useSlackMirrorCopy()
  if (!mirror) {
    return null
  }
  return (
    <NativeChatConnectorAskerTag
      asker={conversationMirrorPostedAsker(mirror.link)}
      postedFrom={say(conversationMirrorView(mirror.link, mirror.botName).short)}
      nameless={nameless}
    />
  )
}

export function NativeChatSlackMirrorPostLine({
  itemId,
  post
}: {
  itemId: string
  post: SlackMirrorPost | undefined
}): React.JSX.Element | null {
  const mirror = useNativeChatSlackMirrorContext()
  const t = useTranslate()
  const say = useSlackMirrorCopy()
  const line = mirror ? conversationMirrorPostLine(post, mirror.link.source) : null
  if (!line || !mirror) {
    return null
  }
  const Icon = mirror.link.source === 'lark' ? LarkIcon : SlackIcon
  if (line.kind === 'posting') {
    return (
      <div className="flex items-center gap-1 text-2xs text-chat-foreground-faint">
        <Icon className="size-3 shrink-0 opacity-60 grayscale" aria-hidden />
        <span>{say(line.copy)}</span>
      </div>
    )
  }
  return (
    <div className="flex max-w-[85%] flex-wrap items-center gap-2 text-2xs text-destructive/80">
      <span className="flex min-w-0 items-center gap-1">
        <AlertCircle className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 [overflow-wrap:anywhere]">{say(line.copy)}</span>
      </span>
      {mirror.link.mirrorBlocked ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void mirror.post(itemId, 'retry')}
        >
          {t('components.native-chat.slackMirror.retry', 'Retry')}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => void mirror.post(itemId, 'dismiss')}
      >
        {t('components.native-chat.dismissDeliveryNotice', 'Dismiss')}
      </Button>
    </div>
  )
}
