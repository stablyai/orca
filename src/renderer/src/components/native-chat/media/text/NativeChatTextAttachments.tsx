import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { NativeChatImageAttachments } from '../images/NativeChatImageAttachments'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { createContext, useContext, useState, useMemo, type ReactNode } from 'react'
import { NativeChatFileCard, nativeChatFileType } from '../../files/NativeChatFileCard'
import {
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  nativeChatAttachmentDisplay,
  chatTextAttachmentName,
  isAbsoluteChatPath,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  useNativeChatFileOpen,
  useNativeChatLinkClick
} from '../../links/actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../../links/actions/use-native-chat-file-link-click'
import { NativeChatAttachmentPreview } from '../files/NativeChatAttachmentPreview'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { handleChatAttachmentClick, isChatAttachmentHtmlPage } from './native-chat-attachment-click'

/** Opens a chat attachment: a stored file or live paste in its preview, any other file as a chat file link. */
export type NativeChatAttachmentOpen = {
  canOpen: (path: string) => boolean
  open: (path: string, text?: string) => void
}

export const NativeChatAttachmentOpener = createContext<NativeChatAttachmentOpen | null>(null)

export function NativeChatTextAttachmentScope({
  enabled,
  children
}: {
  enabled: boolean
  children: ReactNode
}) {
  return enabled ? (
    <StructuredAttachmentScope>{children}</StructuredAttachmentScope>
  ) : (
    <>{children}</>
  )
}

function openAsChatFile(fileOpen: NativeChatFileOpener, path: string): void {
  const href = createNativeChatFileHref(path, 'literal')
  fileOpen.open(href, { destination: fileOpen.destinationFor(href) })
}

function StructuredAttachmentScope({ children }: { children: ReactNode }) {
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const context = imageOwner?.runtimeContext ?? null
  const visible = imageOwner?.isVisible ?? true
  const owner = JSON.stringify(context)
  const fileOpen = useNativeChatFileOpen()
  const [selection, setSelection] = useState<{
    owner: string
    path: string
    text?: string
  } | null>(null)
  // Only the preview retires when its chat hides or changes owner; the editor stays mounted.
  if (selection && (selection.owner !== owner || !visible)) {
    setSelection(null)
  }
  const selected = visible && selection?.owner === owner ? selection : null
  const opener = useMemo<NativeChatAttachmentOpen>(
    () => ({
      canOpen: (path) =>
        isChatAttachmentStorePath(path)
          ? context !== null
          : Boolean(fileOpen && isAbsoluteChatPath(path)),
      open: (path, text) => {
        if (!visible) {
          return
        }
        if (text !== undefined || isChatAttachmentStorePath(path)) {
          setSelection({ owner, path, text })
        } else if (fileOpen) {
          openAsChatFile(fileOpen, path)
        }
      }
    }),
    [context, fileOpen, owner, visible]
  )
  return (
    <NativeChatAttachmentOpener.Provider value={opener}>
      {children}
      {selected ? (
        <NativeChatAttachmentPreview
          key={JSON.stringify([selected.path, context])}
          {...selected}
          target={context?.target ?? null}
          runtimeContext={context}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </NativeChatAttachmentOpener.Provider>
  )
}

function AttachmentButton({
  path,
  visible,
  onPreview
}: {
  path: string
  visible: boolean
  onPreview: () => void
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const opener = useContext(NativeChatAttachmentOpener)
  const fileOpen = useNativeChatFileOpen()
  const onLinkClick = useNativeChatLinkClick()
  const uploadState = useNativeChatStagedUploadState(path)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  const name = chatTextAttachmentName(
    path,
    t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  )
  const stored = isChatAttachmentStorePath(path)
  const openPreview = stored
    ? opener
      ? opener.canOpen(path)
        ? () => opener.open(path)
        : null
      : onPreview
    : null
  const openFile = !stored
    ? opener?.canOpen(path)
      ? () => opener.open(path)
      : fileOpen
        ? () => openAsChatFile(fileOpen, path)
        : null
    : null
  const isHtmlPage = isChatAttachmentHtmlPage(path, onLinkClick)
  const canOpen = Boolean(openPreview || openFile || isHtmlPage || (stored && onLinkClick))
  const actionLabel =
    openPreview && !onLinkClick
      ? t('components.native-chat.attachment.preview', 'Preview attachment')
      : t('auto.components.terminal.pane.TerminalLinkActionPopover.openFile', 'Open file')
  return (
    <NativeChatFileCard
      variant="card"
      path={path}
      name={name}
      // Type only in v1: a size would need an owner-scoped read per attachment.
      meta={
        uploadFailed
          ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
          : uploadProgress !== undefined
            ? `${t('components.native-chat.composer.uploadingLabel', 'Uploading')} ${uploadProgress}%`
            : nativeChatFileType(path)
      }
      uploadState={uploadState}
      action={
        canOpen
          ? {
              label: actionLabel,
              // The full name, which the card may truncate, alongside what a click does.
              tooltip: uploadFailed
                ? uploadState.reason
                : uploadProgress !== undefined
                  ? `${name} (${uploadProgress}%)`
                  : `${actionLabel}: ${name}`,
              onOpen: (event) => {
                if (!visible) {
                  return
                }
                handleChatAttachmentClick(event, {
                  path,
                  onLinkClick,
                  openPreview,
                  openFile
                })
              }
            }
          : null
      }
    />
  )
}

function MessageAttachment({
  path,
  runtimeContext,
  imageText
}: {
  path: string
  runtimeContext?: RuntimeFileOperationArgs | null
  imageText?: string
}) {
  const [open, setOpen] = useState(false)
  const visible = useContext(NativeChatMarkdownImageOwnerContext)?.isVisible ?? true
  if (open && !visible) {
    setOpen(false)
  }
  const card = <AttachmentButton path={path} visible={visible} onPreview={() => setOpen(true)} />
  // The fallback card unmounts when its thumbnail scrolls away. Keep its dialog here.
  return (
    <>
      {imageText !== undefined ? (
        <NativeChatImageAttachments
          failureFallback={card}
          blocks={[
            { type: 'image-ref', path },
            { type: 'text', text: imageText }
          ]}
          runtimeContext={runtimeContext}
        />
      ) : (
        card
      )}
      {open && visible ? (
        <NativeChatAttachmentPreview
          path={path}
          target={runtimeContext?.target ?? null}
          runtimeContext={runtimeContext}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

export function NativeChatTextAttachments({
  content,
  structured,
  hideTokens = true,
  previewStoredImages = false,
  runtimeContext,
  renderText
}: {
  content: string
  structured: boolean
  hideTokens?: boolean
  previewStoredImages?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  renderText: (text: string) => ReactNode
}) {
  const { paths, text } = useMemo(
    () => (structured ? nativeChatAttachmentDisplay(content) : { paths: [], text: content }),
    [content, structured]
  )
  return (
    <>
      {!hideTokens || text || paths.length === 0 ? renderText(hideTokens ? text : content) : null}
      {paths.map((path) => (
        <MessageAttachment
          key={JSON.stringify([path, runtimeContext])}
          path={path}
          runtimeContext={runtimeContext}
          imageText={
            previewStoredImages &&
            runtimeContext &&
            isChatAttachmentStorePath(path) &&
            isAgentInlineImagePath(path)
              ? text
              : undefined
          }
        />
      ))}
    </>
  )
}
