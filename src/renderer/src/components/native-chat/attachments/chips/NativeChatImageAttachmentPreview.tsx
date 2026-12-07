import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, FileText, Image as ImageIcon, ImageOff, RotateCw, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { useLocalImageSrc } from '@/components/editor/document-images/useLocalImageSrc'
import { localImagePathToSrc } from '@/components/editor/document-images/local-image-src-path'
import { observeTranscriptVisibility } from '../../media/images/native-chat-image-visibility'
import { NativeChatMediaViewer } from '../../media/notes/NativeChatMediaViewer'
import { nativeChatSentNotesNumberMax } from '../../media/notes/native-chat-media-notes'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { isNativeChatStagedUploadPath } from '../../drafts/native-chat-draft-attachment-staging'
import {
  retryNativeChatStagedUpload,
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'
import {
  copyableNativeChatImageSrc,
  keepPreviewOpenForChatMenu
} from '../../media/images/native-chat-image-copy'
import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment'
import { isAgentSessionAttachmentStorePath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { nativeChatImageNumberLabel } from '../../composer/editor/NativeChatImageReferencePill'

type Props = {
  attachment: NativeChatComposerImageAttachment
  /** Structured-chat image position, shared by prompt chips and send markers. */
  number?: number
  /** The paired server the chat runs on; a file stored there is read back through it. */
  hostEnvironmentId?: string
  /** The message box draft holding this chip. Set, Annotate puts a marked copy and its notes there;
   *  outside a chat's message box (an item comment, the browser's annotation strip) it only views. */
  notesScopeKey?: string
  /** Absent where the image only shows, as an answer held to send later does. */
  onRemove?: (id: string) => void
}

export function NativeChatImageAttachmentPreview({
  attachment,
  hostEnvironmentId,
  notesScopeKey,
  number,
  onRemove
}: Props): React.JSX.Element {
  if (attachment.unavailableName !== undefined) {
    return (
      <NativeChatUnavailableImageChip
        id={attachment.id}
        name={attachment.unavailableName}
        number={number}
        onRemove={onRemove}
      />
    )
  }
  return (
    <NativeChatImageThumbnail
      attachment={attachment}
      hostEnvironmentId={hostEnvironmentId}
      notesScopeKey={notesScopeKey}
      number={number}
      onRemove={onRemove}
    />
  )
}

function ImageNumberBadge({
  number,
  raised = false
}: {
  number?: number
  raised?: boolean
}): React.JSX.Element | null {
  if (number === undefined) {
    return null
  }
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute left-0.5 rounded-full bg-background/85 px-1 text-3xs font-medium text-foreground tabular-nums ${raised ? 'bottom-2' : 'bottom-0.5'}`}
    >
      #{number}
    </span>
  )
}

function numberedLabel(number: number | undefined, label: string, t?: Translate): string {
  return number === undefined ? label : `${nativeChatImageNumberLabel(number, t)}: ${label}`
}

function attachmentLabel(path: string, t: Translate = translate): string {
  return isNativeChatPastedImagePath(path)
    ? t('components.native-chat.composer.pastedImageLabel', 'Pasted image')
    : basename(path)
}

function RemoveAttachmentButton({ onRemove }: { onRemove: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={t('components.native-chat.composer.removeAttachment', 'Remove attachment')}
      className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full border border-border bg-chat-canvas text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <X className="size-3" />
    </button>
  )
}

/** Missing files can be reattached; a new paste cannot recover a missing pasted image, so offer removal only. */
function NativeChatUnavailableImageChip({
  id,
  name,
  number,
  onRemove
}: {
  id: string
  name: string
  number?: number
  onRemove?: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const pasted = isNativeChatPastedImagePath(name)
  const label = attachmentLabel(name, t)
  const explanation = pasted
    ? t(
        'components.native-chat.composer.pastedImageNotBroughtBack',
        "This pasted image couldn't be brought back with this draft. Remove it, and paste it again if you still need it."
      )
    : t(
        'components.native-chat.composer.imageNotBroughtBack',
        "{{name}} couldn't be brought back with this draft. Attach it again or remove it.",
        { name: label }
      )
  const hint = pasted
    ? t('components.native-chat.composer.pastedImageNotKeptLabel', 'Not kept')
    : t('components.native-chat.composer.imageAttachAgainLabel', 'Attach again')
  return (
    <div className="relative h-14 max-w-40 shrink-0">
      <div
        role="img"
        aria-label={numberedLabel(number, explanation, t)}
        title={explanation}
        className="flex h-full items-center gap-2 rounded-md border border-dashed border-border bg-background px-2"
      >
        <ImageOff className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col text-xs">
          <span className="truncate text-foreground">{label}</span>
          <span className="truncate text-muted-foreground">{hint}</span>
        </div>
        <ImageNumberBadge number={number} />
      </div>
      {onRemove ? <RemoveAttachmentButton onRemove={() => onRemove(id)} /> : null}
    </div>
  )
}

function NativeChatImageThumbnail({
  attachment,
  hostEnvironmentId,
  notesScopeKey,
  number,
  onRemove
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [isOpen, setIsOpen] = useState(false)
  const [isNearViewport, setIsNearViewport] = useState(false)
  const thumbnailRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = thumbnailRef.current
    if (!element || isNearViewport) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setIsNearViewport(true)
      }
    })
  }, [isNearViewport])
  const isPending = attachment.pending === true
  const uploadState = useNativeChatStagedUploadState(attachment.path || undefined)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  // A stored attachment is a path on the paired server, read back through that server.
  const readEnvironmentId =
    hostEnvironmentId &&
    isAgentSessionAttachmentStorePath(attachment.path) &&
    !isNativeChatStagedUploadPath(attachment.path)
      ? hostEnvironmentId
      : undefined
  const expectedEnvironmentPairingRevision = useAppStore((state) => {
    if (!readEnvironmentId) {
      return undefined
    }
    const environment = state.runtimeEnvironments.find((entry) => entry.id === readEnvironmentId)
    return listedRuntimeEnvironmentRevision(environment, readEnvironmentId)
  })
  const hostReadContext = useMemo(
    () =>
      readEnvironmentId
        ? {
            target: runtimeTargetForOwnerEnvironment(readEnvironmentId),
            worktreeId: null,
            worktreePath: null,
            expectedEnvironmentPairingRevision
          }
        : undefined,
    [expectedEnvironmentPairingRevision, readEnvironmentId]
  )
  const localSrc = useLocalImageSrc(
    !isPending && (isNearViewport || isOpen) ? localImagePathToSrc(attachment.path) : undefined,
    attachment.path,
    attachment.connectionId,
    hostReadContext,
    // Why chat-image: a draft handed off from the host queue may carry paths a paired client chose.
    chatImageAccess()
  )
  // Use the immediate clipboard preview for thumbnails and prefer the stored file for full-size viewing.
  const thumbnailSrc = attachment.previewUrl ?? localSrc
  const fullSizeSrc = localSrc ?? attachment.previewUrl
  const filename = attachmentLabel(attachment.path, t)
  const converting =
    attachment.pendingName !== undefined && isAgentConvertibleImagePath(attachment.pendingName)
  const pendingLabel = !attachment.pendingName
    ? t('components.native-chat.composer.imageSaving', 'Saving pasted image…')
    : converting
      ? t('components.native-chat.composer.convertingImage', 'Converting {{name}} to JPEG…', {
          name: attachment.pendingName
        })
      : t('components.native-chat.composer.uploadingFile', 'Uploading {{name}}…', {
          name: attachment.pendingName
        })
  const label = !isPending
    ? filename
    : converting
      ? pendingLabel
      : (attachment.pendingName ?? pendingLabel)
  // A dropped document uploads as a chip too, and becomes an `@` reference once stored.
  const isFile =
    attachment.pendingName !== undefined &&
    !converting &&
    !isAgentInlineImagePath(attachment.pendingName)
  const KindIcon = isFile ? FileText : ImageIcon
  // The thumbnail may be the downscaled clipboard preview; copy only the file.
  const copySrc = copyableNativeChatImageSrc(localSrc)

  return (
    <>
      <div ref={thumbnailRef} className="relative size-14 shrink-0">
        <button
          type="button"
          aria-label={numberedLabel(
            number,
            isPending
              ? pendingLabel
              : `${t('components.native-chat.composer.viewAttachment', 'View image')}: ${label}`,
            t
          )}
          aria-busy={isPending}
          title={uploadFailed ? uploadState.reason : label}
          data-native-chat-copy-image-src={copySrc}
          onClick={() => setIsOpen(true)}
          className={`flex size-full items-center justify-center overflow-hidden rounded-md border bg-chat-canvas transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring${uploadFailed ? ' border-destructive/70' : ' border-border'}`}
        >
          {thumbnailSrc ? (
            <img
              src={thumbnailSrc}
              alt={label}
              className={`size-full object-cover${isPending ? ' opacity-50' : ''}`}
            />
          ) : isPending ? (
            <span className="flex max-w-full flex-col items-center gap-1 px-1">
              <LoadingSpinner className="size-4 shrink-0 text-muted-foreground" />
              {attachment.pendingName && (!converting || number === undefined) ? (
                <span className="max-w-full truncate text-xs text-muted-foreground">
                  {attachment.pendingName}
                </span>
              ) : null}
            </span>
          ) : (
            <KindIcon className="size-5 text-muted-foreground" />
          )}
        </button>
        {isPending && thumbnailSrc ? (
          <span className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center rounded-b-md bg-chat-canvas/90 py-0.5">
            <LoadingSpinner className="size-3 text-muted-foreground" />
          </span>
        ) : uploadProgress !== undefined ? (
          <span
            role="progressbar"
            aria-valuenow={uploadProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="pointer-events-none absolute inset-x-0.5 bottom-0.5 h-1 overflow-hidden rounded-full bg-muted/85"
          >
            <span
              className="block h-full bg-primary transition-[width] duration-150"
              style={{ width: `${Math.max(4, uploadProgress)}%` }}
            />
          </span>
        ) : uploadFailed ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              retryNativeChatStagedUpload(attachment.path)
            }}
            title={uploadState.reason}
            aria-label={t('components.native-chat.composer.retryUpload', 'Retry upload')}
            className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 rounded-b-md bg-destructive/90 py-0.5 text-3xs font-medium text-destructive-foreground hover:bg-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RotateCw className="size-2.5 shrink-0" aria-hidden />
            <span>{t('common.retry', 'Retry')}</span>
          </button>
        ) : null}
        {uploadFailed ? (
          <AlertCircle
            aria-hidden
            className="pointer-events-none absolute left-0.5 top-0.5 size-3.5 rounded-full bg-background/85 p-0.5 text-destructive"
          />
        ) : null}
        {!uploadFailed ? (
          <ImageNumberBadge number={number} raised={uploadProgress !== undefined} />
        ) : null}
        {onRemove ? <RemoveAttachmentButton onRemove={() => onRemove(attachment.id)} /> : null}
      </div>
      <NativeChatMediaViewer
        open={isOpen}
        onOpenChange={setIsOpen}
        src={fullSizeSrc ?? null}
        title={label}
        source={{
          path: attachment.path,
          ...(attachment.connectionId ? { connectionId: attachment.connectionId } : {})
        }}
        opener={thumbnailRef}
        // Notes go into this chat's message box as a marked copy and text; elsewhere it only views.
        annotatable={Boolean(onRemove && notesScopeKey)}
        // Numbering goes on after the notes already in the message, as it does for a sent message.
        offset={
          isOpen && notesScopeKey
            ? nativeChatSentNotesNumberMax(readNativeChatComposerDraft(notesScopeKey).text)
            : 0
        }
        onInteractOutside={keepPreviewOpenForChatMenu}
        copySrc={copySrc}
        fallback={
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {isPending ? (
              <>
                <LoadingSpinner className="size-4" />
                {pendingLabel}
              </>
            ) : (
              <>
                <ImageIcon className="size-4" />
                {t(
                  'components.native-chat.composer.imagePreviewUnavailable',
                  'Preview unavailable'
                )}
              </>
            )}
          </div>
        }
      />
    </>
  )
}
