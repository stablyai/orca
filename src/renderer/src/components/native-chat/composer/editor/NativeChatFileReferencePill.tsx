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
import { AlertCircle, FileX, Hourglass } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { getFileTypeIcon } from '@/lib/file-icons/file-type-icons'
import { NativeChatUploadProgressRing } from '../../files/NativeChatUploadProgressRing'
import { NativeChatPromptPill } from './NativeChatPromptPill'
import { useComposerUploadState } from '../../attachments/uploads/native-chat-upload-refusal-copy'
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
  const {
    state: uploadState,
    progress: uploadProgress,
    failed: uploadFailed
  } = useComposerUploadState(path || undefined)
  // A video in the message box opens as any file does; notes on its frames are made from a link in
  // a reply, and a click says so (with nothing else to open, the click says only that).
  const video = !pasted && isNativeChatVideoPath(path)
  // A titled paste (an attached chat transcript) is saved under its title, so its name says more.
  const titled = pasted && Boolean(path) && !isNativeChatPastedTextPath(path)
  const label = unsaved
    ? t('components.native-chat.composer.pasteNotSavedLabel', 'Paste not saved')
    : pasted && !titled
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
        uploadFailed ? (
          <AlertCircle className="size-3 text-destructive" aria-hidden />
        ) : !unsaved && uploadProgress !== undefined ? (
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
          : uploadFailed
            ? `${label}, not uploaded`
            : pasted
              ? undefined
              : t('components.native-chat.composer.filePillLabel', 'File: {{name}}', {
                  name: label
                })
      }
      selected={selected}
      title={
        unsaved
          ? nativeChatPasteNotSavedNotice(t)
          : uploadProgress !== undefined
            ? `${label} (${uploadProgress}%)`
            : label
      }
      data-native-chat-file-reference={path}
    />
  )
  const content = uploadFailed ? (
    <span className="inline [&>[data-slot=badge]]:border-destructive/70">{pill}</span>
  ) : (
    pill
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
          {content}
        </button>
      ) : (
        content
      )}
    </NodeViewWrapper>
  )
}
