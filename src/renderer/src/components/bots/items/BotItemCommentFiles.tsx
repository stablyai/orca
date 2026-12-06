// A comment's files as file links, styled as chat's: their names in one wrapping line. A stored file
// opens chat's preview; any other goes through the item view's link handler (popover, ⌘ / ⇧⌘ clicks).
// A stored HTML file is a page, so it takes the link handler too, which opens HTML where http links do.
import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../native-chat/links/actions/native-chat-link-click-context'
import { isHtmlFilePath } from '../../terminal-pane/links/files/local-html-file-destinations'
import { NativeChatAttachmentOpener } from '../../native-chat/media/text/NativeChatTextAttachments'

export function BotItemCommentFiles({
  paths
}: {
  paths: readonly string[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const openAttachment = useContext(NativeChatAttachmentOpener)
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
        // Where links can't open, HTML still shows as source in the preview rather than not at all.
        const page = Boolean(onLinkClick) && isHtmlFilePath(path)
        const preview =
          openAttachment && !page && isChatAttachmentStorePath(path) && openAttachment.canOpen(path)
            ? openAttachment
            : null
        const href = createNativeChatFileHref(path, 'literal')
        return (
          <a
            key={path}
            href={href}
            title={name}
            className="min-w-0 max-w-full truncate text-primary underline underline-offset-2 hover:text-primary/80"
            onClick={(event) => {
              event.preventDefault()
              // A modified click keeps its own destination (Orca editor, system app).
              const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
              if (preview && !modified) {
                preview.open(path)
              } else {
                onLinkClick?.(event, href)
              }
            }}
          >
            {name}
          </a>
        )
      })}
    </div>
  )
}
