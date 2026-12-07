import { useContext } from 'react'
import { isChatAttachmentStorePath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  handleChatAttachmentClick,
  isChatAttachmentHtmlPage
} from '../../media/text/native-chat-attachment-click'
import { NativeChatAttachmentOpener } from '../../media/text/NativeChatTextAttachments'
import {
  useNativeChatPastedTextScope,
  useNativeChatPastedTextState
} from './native-chat-pasted-text-state'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { AlertCircle, FileX, Hourglass, RotateCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { getFileTypeIcon } from '@/lib/file-icons/file-type-icons'
import { NativeChatPromptPill } from './NativeChatPromptPill'
import {
  retryNativeChatStagedUpload,
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'
import { isNativeChatPastedTextPath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import {
  nativeChatPastedTextOperations,
  nativeChatPasteNotSavedNotice,
  nativeChatPastedTextId,
  nativeChatPastedTextLabel
} from '../../paste/native-chat-pasted-text-reference'

export function NativeChatFileReferencePill({ node, selected }: NodeViewProps): React.JSX.Element {
  const t = useTranslate()
  const state = useNativeChatPastedTextState(String(node.attrs.token))
  const path = state && state !== 'saving' && state !== 'unsaved' ? state : String(node.attrs.path)
  const pasteId = nativeChatPastedTextId(String(node.attrs.token))
  // A paste's pill with no saving behind it was lost to a restart: its text was only in memory.
  const open = useContext(NativeChatAttachmentOpener)
  const onLinkClick = useNativeChatLinkClick()
  const scope = useNativeChatPastedTextScope()
  const live = pasteId ? nativeChatPastedTextOperations.get(pasteId) : undefined
  const liveText = live?.scopeKey === scope ? live.text : undefined
  const stored = liveText !== undefined || isChatAttachmentStorePath(path)
  const openPreview =
    open && stored && (liveText !== undefined || open.canOpen(path))
      ? () => open.open(path, liveText)
      : null
  const openFile = open && !stored && open.canOpen(path) ? () => open.open(path) : null
  // An unsaved paste opens from memory; stored files without a preview fall through to the link handler.
  const canOpen = Boolean(
    openPreview ||
    openFile ||
    isChatAttachmentHtmlPage(path, onLinkClick, liveText) ||
    (liveText === undefined && isChatAttachmentStorePath(path) && onLinkClick)
  )
  const unsaved = state === 'unsaved'
  const pasted = unsaved || Boolean(pasteId) || isNativeChatPastedTextPath(path)
  const uploadState = useNativeChatStagedUploadState(path || undefined)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  const label = unsaved
    ? t('components.native-chat.composer.pasteNotSavedLabel', 'Paste not saved')
    : pasted
      ? nativeChatPastedTextLabel(t)
      : basename(path)
  const retryButton = uploadFailed ? (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        retryNativeChatStagedUpload(path)
      }}
      title={uploadState.reason}
      aria-label={t('components.native-chat.composer.retryUpload', 'Retry upload')}
      className="ml-1 inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-2xs font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <RotateCw className="size-2.5" aria-hidden />
      <span>{t('common.retry', 'Retry')}</span>
    </button>
  ) : null
  const pill = (
    <NativeChatPromptPill
      icon={
        unsaved
          ? FileX
          : uploadFailed
            ? AlertCircle
            : state === 'saving'
              ? Hourglass
              : getFileTypeIcon(path)
      }
      label={label}
      // A paste's own label ("Pasted text") already says what it is.
      spokenLabel={
        pasted
          ? undefined
          : t('components.native-chat.composer.filePillLabel', 'File: {{name}}', { name: label })
      }
      selected={selected}
      title={
        unsaved
          ? nativeChatPasteNotSavedNotice(t)
          : uploadFailed
            ? uploadState.reason
            : uploadProgress !== undefined
              ? `${label} (${uploadProgress}%)`
              : path || undefined
      }
      className={
        uploadFailed
          ? 'border-destructive/60'
          : uploadProgress !== undefined
            ? 'relative overflow-hidden'
            : undefined
      }
      trailing={
        uploadProgress !== undefined ? (
          <span
            role="progressbar"
            aria-valuenow={uploadProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-muted/70"
          >
            <span
              className="block h-full bg-primary transition-[width] duration-150"
              style={{ width: `${Math.max(4, uploadProgress)}%` }}
            />
          </span>
        ) : undefined
      }
      data-native-chat-file-reference={path}
    />
  )
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      {canOpen ? (
        <button
          type="button"
          className="inline max-w-full cursor-pointer text-left"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) =>
            handleChatAttachmentClick(event, {
              path,
              text: liveText,
              onLinkClick,
              openPreview,
              openFile
            })
          }
        >
          {pill}
        </button>
      ) : (
        pill
      )}
      {retryButton}
    </NodeViewWrapper>
  )
}
