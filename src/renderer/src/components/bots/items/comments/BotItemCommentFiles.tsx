// A comment's files as file links, styled as subtle monochrome pills with file-type cues. A click
// goes through the item view's link handler (popover, ⌘ / ⇧⌘ clicks); chat's preview is only a fallback.
import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  nativeChatFileLinkBadge,
  nativeChatFileLinkKind
} from '#shared/native-chat/file-access/file-link-kind'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../../native-chat/links/actions/native-chat-link-click-context'
import { isNativeChatStagedFileInScope } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { isBrowserAttachmentFileToken } from '@/lib/files/drop/browser-attachment-files'
import { handleChatAttachmentClick } from '../../../native-chat/media/text/native-chat-attachment-click'
import { NativeChatAttachmentOpener } from '../../../native-chat/media/text/NativeChatTextAttachments'
import { FileLinkTypeBadge, FileLinkTypeIcon } from '@/components/native-chat/links/FileLinkTypeCue'

export function BotItemCommentFiles({
  paths,
  stagedScope
}: {
  paths: readonly string[]
  stagedScope?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const openAttachment = useContext(NativeChatAttachmentOpener)
  if (paths.length === 0) {
    return null
  }
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
      {paths.map((path) => {
        const name = chatTextAttachmentName(
          path,
          t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
        )
        const kind = nativeChatFileLinkKind(path, { pathKind: 'literal' })
        const badge = nativeChatFileLinkBadge(kind)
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
            title={badge ? `${name} · ${badge}` : name}
            data-file-link-kind={kind}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 font-medium text-foreground no-underline hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(event) => {
              event.preventDefault()
              handleChatAttachmentClick(event, { path, previewOnly, onLinkClick, openPreview })
            }}
          >
            <FileLinkTypeIcon kind={kind} className="text-muted-foreground" />
            <span className="min-w-0 truncate">{name}</span>
            <FileLinkTypeBadge kind={kind} />
          </a>
        )
      })}
    </div>
  )
}
