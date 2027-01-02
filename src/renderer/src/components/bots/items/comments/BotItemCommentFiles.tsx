// A comment's files as one-line chips: icon and name, the name cut before its extension. A click goes
// through the item view's link handler (popover, ⌘ / ⇧⌘ clicks); chat's preview is only a fallback.
import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../../native-chat/links/actions/native-chat-link-click-context'
import { isNativeChatStagedFileInScope } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { isBrowserAttachmentFileToken } from '@/lib/files/drop/browser-attachment-files'
import { handleChatAttachmentClick } from '../../../native-chat/media/text/native-chat-attachment-click'
import { NativeChatAttachmentOpener } from '../../../native-chat/media/text/NativeChatTextAttachments'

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
    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[13px]">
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
        const ext = /\.[^./]+$/.exec(name)?.[0] ?? ''
        return (
          <button
            key={path}
            type="button"
            title={name}
            aria-label={name}
            className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 text-left outline-none cursor-pointer transition-colors hover:border-border hover:bg-[color-mix(in_srgb,var(--muted),var(--foreground)_7%)] active:bg-[color-mix(in_srgb,var(--muted),var(--foreground)_12%)] dark:hover:bg-accent dark:active:bg-muted-foreground/20 focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={(event) =>
              handleChatAttachmentClick(event, { path, previewOnly, onLinkClick, openPreview })
            }
          >
            <FileTypeIcon filePath={path} className="size-3.5 shrink-0" />
            <span className="flex min-w-0">
              <span className="truncate">{name.slice(0, name.length - ext.length)}</span>
              <span className="shrink-0">{ext}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
