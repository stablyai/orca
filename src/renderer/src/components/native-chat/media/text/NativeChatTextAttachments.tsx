import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { createContext, useContext, useState, useMemo, type ReactNode } from 'react'
import { NativeChatFileCard, nativeChatFileType } from '../../files/NativeChatFileCard'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  nativeChatAttachmentPaths,
  chatTextAttachmentName,
  isAbsoluteChatPath,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { NativeChatAttachmentPreview } from '../files/NativeChatAttachmentPreview'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'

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

/** Opens `path` where Orca opens chat file links (the editor's viewers); false where this chat can't. */
function useOpenAsChatFile(): ((path: string) => void) | null {
  const fileOpen = useNativeChatFileOpen()
  return useMemo(
    () =>
      fileOpen
        ? (path: string) => {
            const href = createNativeChatFileHref(path, 'literal')
            fileOpen.open(href, { destination: fileOpen.destinationFor(href) })
          }
        : null,
    [fileOpen]
  )
}

function StructuredAttachmentScope({ children }: { children: ReactNode }) {
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const context = imageOwner?.runtimeContext ?? null
  const visible = imageOwner?.isVisible ?? true
  const owner = JSON.stringify(context)
  const openAsFile = useOpenAsChatFile()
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
          : Boolean(openAsFile && isAbsoluteChatPath(path)),
      open: (path, text) => {
        if (!visible) {
          return
        }
        if (text !== undefined || isChatAttachmentStorePath(path)) {
          setSelection({ owner, path, text })
        } else {
          openAsFile?.(path)
        }
      }
    }),
    [context, openAsFile, owner, visible]
  )
  return (
    <NativeChatAttachmentOpener.Provider value={opener}>
      {children}
      {selected ? (
        <NativeChatAttachmentPreview
          key={JSON.stringify([selected.path, context])}
          {...selected}
          target={context?.target ?? null}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </NativeChatAttachmentOpener.Provider>
  )
}

function AttachmentButton({
  path,
  runtimeContext
}: {
  path: string
  runtimeContext?: RuntimeFileOperationArgs | null
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState(false)
  const opener = useContext(NativeChatAttachmentOpener)
  const openAsFile = useOpenAsChatFile()
  const visible = useContext(NativeChatMarkdownImageOwnerContext)?.isVisible ?? true
  const name = chatTextAttachmentName(
    path,
    t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  )
  if (open && !visible) {
    setOpen(false)
  }
  const stored = isChatAttachmentStorePath(path)
  const onOpen = opener?.canOpen(path)
    ? () => opener.open(path)
    : stored
      ? () => setOpen(true)
      : openAsFile
        ? () => openAsFile(path)
        : null
  const previewLabel = t('components.native-chat.attachment.preview', 'Preview attachment')
  return (
    <>
      <NativeChatFileCard
        variant="card"
        path={path}
        name={name}
        // Type only in v1: a size would need an owner-scoped read per attachment.
        meta={nativeChatFileType(path)}
        action={
          onOpen
            ? {
                label: previewLabel,
                // The full name, which the card may truncate, alongside what a click does.
                tooltip: `${previewLabel}: ${name}`,
                onOpen: () => visible && onOpen()
              }
            : null
        }
      />
      {open && visible ? (
        <NativeChatAttachmentPreview
          path={path}
          target={runtimeContext?.target ?? null}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

export function NativeChatTextAttachments({
  content,
  structured,
  runtimeContext,
  renderText
}: {
  content: string
  structured: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  renderText: (text: string) => ReactNode
}) {
  const paths = useMemo(
    () => (structured ? nativeChatAttachmentPaths(content) : []),
    [content, structured]
  )
  return (
    <>
      {renderText(content)}
      {paths.map((path) => (
        <AttachmentButton
          key={JSON.stringify([path, runtimeContext])}
          path={path}
          runtimeContext={runtimeContext}
        />
      ))}
    </>
  )
}
