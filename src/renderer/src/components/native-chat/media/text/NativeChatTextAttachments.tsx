import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { createContext, useContext, useState, useMemo, type ReactNode } from 'react'
import { NativeChatFileCard, nativeChatFileType } from '../../files/NativeChatFileCard'
import {
  isNativeChatStagedFileInScope,
  useIsNativeChatStagedFileInScope,
  useNativeChatStagedScopePaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '@/store/native-chat/drafts/native-chat-staged-uploads'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  nativeChatAttachmentDisplay,
  chatTextAttachmentName,
  isAbsoluteChatPath,
  isAttachmentCardPath,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { isDropStagingPath } from '../../../../../../shared/file-import/drop-staging-ignore'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  useNativeChatFileOpen,
  useNativeChatLinkClick
} from '../../links/actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../../links/actions/use-native-chat-file-link-click'
import { NativeChatAttachmentZip } from '@/components/native-chat/media/files/NativeChatAttachmentZip'
import { NativeChatAttachmentPreview } from '../files/NativeChatAttachmentPreview'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { handleChatAttachmentClick, isChatAttachmentHtmlPage } from './native-chat-attachment-click'
import { isPairedStagedAttachmentTarget } from './native-chat-text-attachment-read'

/** Opens a chat attachment: a stored file or live paste in its preview, any other file as a chat file link. */
export type NativeChatAttachmentOpen = {
  canOpen: (path: string) => boolean
  open: (path: string, text?: string) => void
}

export const NativeChatAttachmentOpener = createContext<NativeChatAttachmentOpen | null>(null)

export function NativeChatTextAttachmentScope({
  enabled,
  draftScopeKey,
  children
}: {
  enabled: boolean
  draftScopeKey?: string | null
  children: ReactNode
}) {
  return enabled ? (
    <StructuredAttachmentScope draftScopeKey={draftScopeKey}>{children}</StructuredAttachmentScope>
  ) : (
    <>{children}</>
  )
}

function openAsChatFile(fileOpen: NativeChatFileOpener, path: string): void {
  const href = createNativeChatFileHref(path, 'literal')
  fileOpen.open(href, { destination: fileOpen.destinationFor(href) })
}

function StructuredAttachmentScope({
  draftScopeKey,
  children
}: {
  draftScopeKey?: string | null
  children: ReactNode
}) {
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const visualOwner = useNativeChatVisualOwner()
  const context = imageOwner?.runtimeContext ?? null
  const effectiveTarget = context?.target ?? visualOwner?.target ?? null
  const visible = imageOwner?.isVisible ?? true
  // Two chats in one workspace share a context; only the draft tells them apart.
  const owner = JSON.stringify([context, draftScopeKey ?? null])
  const fileOpen = useNativeChatFileOpen()
  const [selection, setSelection] = useState<{
    owner: string
    path: string
    text?: string
    stagedScope?: string
  } | null>(null)
  const selectedStagedAlive = useIsNativeChatStagedFileInScope(
    selection?.stagedScope,
    selection?.path ?? ''
  )
  const expired = Boolean(
    selection?.stagedScope && (selection.stagedScope !== draftScopeKey || !selectedStagedAlive)
  )
  // Only the preview retires when its chat hides, changes owner, or releases its staged file.
  if (selection && (selection.owner !== owner || !visible || expired)) {
    setSelection(null)
  }
  const selected = visible && !expired && selection?.owner === owner ? selection : null
  const opener = useMemo<NativeChatAttachmentOpen>(() => {
    const isPairedStaged = (path: string) =>
      Boolean(
        draftScopeKey &&
        isPairedStagedAttachmentTarget(effectiveTarget, path) &&
        isNativeChatStagedFileInScope(draftScopeKey, path)
      )
    return {
      canOpen: (path) =>
        isPairedStaged(path)
          ? true
          : isChatAttachmentStorePath(path)
            ? context !== null
            : Boolean(fileOpen && isAbsoluteChatPath(path)),
      open: (path, text) => {
        if (!visible) {
          return
        }
        if (text !== undefined) {
          setSelection({ owner, path, text })
        } else if (isPairedStaged(path) && draftScopeKey) {
          setSelection({ owner, path, stagedScope: draftScopeKey })
        } else if (isChatAttachmentStorePath(path)) {
          setSelection({ owner, path })
        } else if (fileOpen) {
          openAsChatFile(fileOpen, path)
        }
      }
    }
  }, [context, draftScopeKey, effectiveTarget, fileOpen, owner, visible])
  return (
    <NativeChatAttachmentOpener.Provider value={opener}>
      {children}
      {selected ? (
        <NativeChatAttachmentPreview
          key={JSON.stringify([selected.path, selected.stagedScope ?? null, context])}
          path={selected.path}
          text={selected.text}
          stagedScope={selected.stagedScope}
          target={effectiveTarget}
          runtimeContext={context}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </NativeChatAttachmentOpener.Provider>
  )
}

function AttachmentButton({
  path,
  runtimeContext,
  stagedScope
}: {
  path: string
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState<'staged' | 'stored' | null>(null)
  const opener = useContext(NativeChatAttachmentOpener)
  const fileOpen = useNativeChatFileOpen()
  const onLinkClick = useNativeChatLinkClick()
  const visible = useContext(NativeChatMarkdownImageOwnerContext)?.isVisible ?? true
  const visualOwner = useNativeChatVisualOwner()
  const effectiveTarget = runtimeContext?.target ?? visualOwner?.target ?? null
  const stagedInScope = useIsNativeChatStagedFileInScope(stagedScope, path)
  const staged = Boolean(
    stagedScope && stagedInScope && isPairedStagedAttachmentTarget(effectiveTarget, path)
  )
  const uploadState = useNativeChatStagedUploadState(path)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  const name = chatTextAttachmentName(
    path,
    t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  )
  const activeOpen = visible && !(open === 'staged' && !staged) ? open : null
  if (open && !activeOpen) {
    setOpen(null)
  }
  const stored = staged || isChatAttachmentStorePath(path)
  // A referenced file shows its path, to tell same-named files apart; an uploaded copy's is internal.
  const hoverName = stored || isDropStagingPath(path) ? name : path
  const openPreview = staged
    ? () => setOpen('staged')
    : stored
      ? opener
        ? opener.canOpen(path)
          ? () => opener.open(path)
          : null
        : () => setOpen('stored')
      : null
  const openFile = !stored
    ? opener?.canOpen(path)
      ? () => opener.open(path)
      : fileOpen
        ? () => openAsChatFile(fileOpen, path)
        : null
    : null
  const isHtmlPage = !staged && isChatAttachmentHtmlPage(path, onLinkClick)
  const canOpen = Boolean(
    openPreview || openFile || isHtmlPage || (!staged && stored && onLinkClick)
  )
  const actionLabel =
    openPreview && (staged || !onLinkClick)
      ? t('components.native-chat.attachment.preview', 'Preview attachment')
      : t('auto.components.terminal.pane.TerminalLinkActionPopover.openFile', 'Open file')
  return (
    <>
      <NativeChatFileCard
        variant="card"
        path={path}
        name={name}
        hoverName={hoverName}
        // Type only in v1: a size would need an owner-scoped read per attachment.
        meta={
          uploadProgress !== undefined
            ? `${t('components.native-chat.composer.uploadingLabel', 'Uploading')} ${uploadProgress}%`
            : nativeChatFileType(path)
        }
        uploadState={uploadState}
        action={
          canOpen
            ? {
                label: actionLabel,
                tooltip: uploadFailed
                  ? uploadState.reason
                  : uploadProgress !== undefined
                    ? `${name} (${uploadProgress}%)`
                    : `${actionLabel}: ${hoverName}`,
                onOpen: (event) => {
                  if (!visible) {
                    return
                  }
                  handleChatAttachmentClick(event, {
                    path,
                    previewOnly: staged,
                    onLinkClick,
                    openPreview,
                    openFile
                  })
                }
              }
            : null
        }
      />
      {activeOpen ? (
        <NativeChatAttachmentPreview
          path={path}
          stagedScope={activeOpen === 'staged' ? (stagedScope ?? undefined) : undefined}
          target={effectiveTarget}
          runtimeContext={runtimeContext}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  )
}

export function NativeChatTextAttachments({
  content,
  structured,
  hideTokens = true,
  imagePaths,
  allowZip = true,
  runtimeContext,
  stagedScope,
  renderText
}: {
  content: string
  structured: boolean
  hideTokens?: boolean
  imagePaths?: readonly string[]
  allowZip?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  renderText: (text: string) => ReactNode
}) {
  const stagedPaths = useNativeChatStagedScopePaths(stagedScope)
  const visualOwner = useNativeChatVisualOwner()
  const effectiveTarget = runtimeContext?.target ?? visualOwner?.target ?? null
  const { paths, text } = useMemo(
    () =>
      structured
        ? nativeChatAttachmentDisplay(
            content,
            stagedScope
              ? (path) =>
                  isAttachmentCardPath(path) ||
                  (isPairedStagedAttachmentTarget(effectiveTarget, path) && stagedPaths.has(path))
              : isAttachmentCardPath
          )
        : { paths: [], text: content },
    [content, effectiveTarget, stagedPaths, stagedScope, structured]
  )
  return (
    <>
      {!hideTokens || text || paths.length === 0 ? renderText(hideTokens ? text : content) : null}
      {paths.map((path) => (
        <AttachmentButton
          key={JSON.stringify([path, runtimeContext])}
          path={path}
          runtimeContext={runtimeContext}
          stagedScope={stagedScope}
        />
      ))}
      {structured && allowZip && paths.length + (imagePaths?.length ?? 0) > 1 ? (
        <NativeChatAttachmentZip
          paths={imagePaths?.length ? [...paths, ...imagePaths] : paths}
          target={runtimeContext?.target}
          stagedPaths={stagedPaths}
        />
      ) : null}
    </>
  )
}
