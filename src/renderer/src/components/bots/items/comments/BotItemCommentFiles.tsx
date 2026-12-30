// A comment's files as file links, styled as chat's: their names in one wrapping line. A click goes
// through the item view's link handler (popover, ⌘ / ⇧⌘ clicks); chat's preview is only a fallback.
// A video on this computer also plays above its link; one that can't leaves just the link.
import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../../native-chat/links/actions/native-chat-link-click-context'
import { isNativeChatStagedFileInScope } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { isBrowserAttachmentFileToken } from '@/lib/files/drop/browser-attachment-files'
import { handleChatAttachmentClick } from '../../../native-chat/media/text/native-chat-attachment-click'
import { NativeChatAttachmentOpener } from '../../../native-chat/media/text/NativeChatTextAttachments'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { chatAttachmentAccess } from '@/lib/files/access/local-file-access'
import { NativeChatMarkdownImageOwnerContext } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'
import { isNativeChatVideoPath } from '@/components/native-chat/media/notes/video/native-chat-video-link'
import { useNativeChatVideoSrc } from '@/components/native-chat/media/notes/video/use-native-chat-video-src'

function CommentVideo({ path, name }: { path: string; name: string }): React.JSX.Element | null {
  const { src, failed } = useNativeChatVideoSrc(path, chatAttachmentAccess())
  const [broken, setBroken] = useState(false)
  const player = useRef<HTMLVideoElement | null>(null)
  // A retained view hides without removing the element, which would keep its sound playing.
  useEffect(() => {
    const video = player.current
    return () => video?.pause()
  }, [])
  if (failed || broken) {
    return null
  }
  return (
    <video
      ref={player}
      src={src ?? undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={name}
      // A fixed shape, so the Activity doesn't move once the size is known.
      className="mb-0.5 block aspect-video w-full max-w-md rounded-md border border-border bg-black"
      onError={() => setBroken(true)}
      onKeyDown={(event) => {
        // Space plays or pauses; the pane would type it into the comment box.
        if (event.key === ' ') {
          event.stopPropagation()
        }
      }}
    />
  )
}

export function BotItemCommentFiles({
  paths,
  stagedScope,
  players = false
}: {
  paths: readonly string[]
  stagedScope?: string | null
  /** Draws a player over each video that can be read here. */
  players?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const openAttachment = useContext(NativeChatAttachmentOpener)
  const target = useContext(NativeChatMarkdownImageOwnerContext)?.runtimeContext?.target
  const canPlay = players && target?.kind === 'local' && !isWebClientLocation()
  if (paths.length === 0) {
    return null
  }
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[13px]">
      {paths.map((path) => {
        const name = chatTextAttachmentName(
          path,
          t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
        )
        const staged = Boolean(stagedScope && isNativeChatStagedFileInScope(stagedScope, path))
        const previewOnly = staged || isBrowserAttachmentFileToken(path)
        const openPreview =
          openAttachment &&
          (staged || isChatAttachmentStorePath(path)) &&
          openAttachment.canOpen(path)
            ? () => openAttachment.open(path)
            : null
        const href = createNativeChatFileHref(path, 'literal')
        const video = canPlay && !previewOnly && isNativeChatVideoPath(path)
        return (
          <div key={path} className="min-w-0 max-w-full has-[video]:basis-full">
            {video ? <CommentVideo path={path} name={name} /> : null}
            <a
              href={href}
              title={name}
              className="block w-fit max-w-full truncate text-primary underline underline-offset-2 hover:text-primary/80"
              onClick={(event) => {
                event.preventDefault()
                handleChatAttachmentClick(event, { path, previewOnly, onLinkClick, openPreview })
              }}
            >
              {name}
            </a>
          </div>
        )
      })}
    </div>
  )
}
