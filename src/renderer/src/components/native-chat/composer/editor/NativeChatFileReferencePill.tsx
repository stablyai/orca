import { useContext } from 'react'
import { isChatAttachmentStorePath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  handleChatAttachmentClick,
  isChatAttachmentHtmlPage
} from '../../media/text/native-chat-attachment-click'
import { isPairedStagedAttachmentTarget } from '../../media/text/native-chat-text-attachment-read'
import { NativeChatAttachmentOpener } from '../../media/text/NativeChatTextAttachments'
import { NativeChatMarkdownImageOwnerContext } from '../../media/images/native-chat-markdown-image-owner'
import { useNativeChatVisualOwner } from '../../media/visuals/native-chat-visual-owner'
import { useIsNativeChatStagedFileInScope } from '../../drafts/native-chat-draft-attachment-staging'
import {
  useNativeChatPastedTextScope,
  useNativeChatPastedTextState
} from './native-chat-pasted-text-state'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { AlertCircle, FileX, Hourglass, RotateCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { getFileTypeIcon } from '@/lib/file-icons/file-type-icons'
import { NativeChatUploadProgressRing } from '../../files/NativeChatUploadProgressRing'
import { NativeChatPromptPill } from './NativeChatPromptPill'
import {
  retryNativeChatStagedUpload,
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'
import {
  explainNativeChatVideoNotesUnavailable,
  isNativeChatVideoPath
} from '../../media/notes/video/native-chat-video-link'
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
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const visualOwner = useNativeChatVisualOwner()
  const onLinkClick = useNativeChatLinkClick()
  const scope = useNativeChatPastedTextScope()
  const live = pasteId ? nativeChatPastedTextOperations.get(pasteId) : undefined
  const liveText = live?.scopeKey === scope ? live.text : undefined
  const stagedInScope = useIsNativeChatStagedFileInScope(scope || null, path)
  const staged = Boolean(
    stagedInScope &&
    isPairedStagedAttachmentTarget(
      imageOwner?.runtimeContext?.target ?? visualOwner?.target ?? null,
      path
    )
  )
  const stored = liveText !== undefined || staged || isChatAttachmentStorePath(path)
  const openPreview =
    open && stored && (liveText !== undefined || open.canOpen(path))
      ? () => open.open(path, liveText)
      : null
  const openFile = open && !stored && open.canOpen(path) ? () => open.open(path) : null
  // An unsaved paste or paired staged file opens in preview; stored files open through the link handler.
  const canOpen = Boolean(
    openPreview ||
    openFile ||
    (!staged && isChatAttachmentHtmlPage(path, onLinkClick, liveText)) ||
    (liveText === undefined && !staged && isChatAttachmentStorePath(path) && onLinkClick)
  )
  const unsaved = state === 'unsaved'
  const pasted = unsaved || Boolean(pasteId) || isNativeChatPastedTextPath(path)
  const uploadState = useNativeChatStagedUploadState(path || undefined)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  // A video in the message box opens as any file does; notes on its frames are made from a link in
  // a reply, and a click says so (with nothing else to open, the click says only that).
  const video = !pasted && isNativeChatVideoPath(path)
  const label = unsaved
    ? t('components.native-chat.composer.pasteNotSavedLabel', 'Paste not saved')
    : pasted
      ? nativeChatPastedTextLabel(t)
      : basename(path)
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
      avatar={
        !unsaved && !uploadFailed && uploadProgress !== undefined ? (
          <NativeChatUploadProgressRing state={uploadState} size="sm" label={label} />
        ) : undefined
      }
      label={label}
      // A paste's own label ("Pasted text") already says what it is; include upload progress when active.
      spokenLabel={
        uploadProgress !== undefined
          ? pasted
            ? `${label} (${uploadProgress}%)`
            : `${t('components.native-chat.composer.filePillLabel', 'File: {{name}}', { name: label })} (${uploadProgress}%)`
          : pasted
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
      data-native-chat-file-reference={path}
    />
  )
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      {canOpen || video ? (
        <button
          type="button"
          className="inline max-w-full cursor-pointer text-left"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (video) {
              explainNativeChatVideoNotesUnavailable('attached', !canOpen)
            }
            if (canOpen) {
              handleChatAttachmentClick(event, {
                path,
                text: liveText,
                previewOnly: staged,
                onLinkClick,
                openPreview,
                openFile
              })
            }
          }}
        >
          {pill}
        </button>
      ) : (
        pill
      )}
      {uploadFailed ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            retryNativeChatStagedUpload(path)
          }}
          title={uploadState.reason}
          aria-label={t('components.native-chat.composer.retryUpload', 'Retry upload')}
          className="ml-1 inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-2xs font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RotateCw className="size-2.5" aria-hidden />
          {t('common.retry', 'Retry')}
        </button>
      ) : null}
    </NodeViewWrapper>
  )
}
