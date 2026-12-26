// A comment's files as file links, styled as chat's: their names in one wrapping line. A click goes
// through the item view's link handler (popover, ⌘ / ⇧⌘ clicks); chat's preview is only a fallback.
import { useContext } from 'react'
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
import { NativeChatAttachmentZip } from '@/components/native-chat/media/files/NativeChatAttachmentZip'
import { NativeChatAttachmentOpener } from '../../../native-chat/media/text/NativeChatTextAttachments'

export function BotItemCommentFiles({
  paths,
  images,
  stagedScope
}: {
  paths: readonly string[]
  images?: readonly { path: string }[]
  stagedScope?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const openAttachment = useContext(NativeChatAttachmentOpener)
  if (paths.length === 0 && (images?.length ?? 0) < 2) {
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
        return (
          <a
            key={path}
            href={href}
            title={name}
            className="min-w-0 max-w-full truncate text-primary underline underline-offset-2 hover:text-primary/80"
            onClick={(event) => {
              event.preventDefault()
              handleChatAttachmentClick(event, { path, previewOnly, onLinkClick, openPreview })
            }}
          >
            {name}
          </a>
        )
      })}
      {!stagedScope && paths.length + (images?.length ?? 0) > 1 ? (
        <NativeChatAttachmentZip
          paths={images?.length ? [...paths, ...images.map((image) => image.path)] : paths}
        />
      ) : null}
    </div>
  )
}
