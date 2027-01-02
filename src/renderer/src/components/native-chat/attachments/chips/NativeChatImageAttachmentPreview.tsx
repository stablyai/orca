import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, ImageOff, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { basename, dirname } from '@/lib/path'
import { useLocalImageSrcResult } from '@/components/editor/document-images/useLocalImageSrc'
import { localImagePathToSrc } from '@/components/editor/document-images/local-image-src-path'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { useNativeChatImageExport } from '../../media/images/native-chat-image-drag'
import { useNativeChatImageOriginal } from '../../media/images/native-chat-image-original'
import {
  useContainCoverImage,
  useNativeChatImageThumbnail
} from '../../media/images/native-chat-image-thumbnail'
import { observeTranscriptVisibility } from '../../media/images/native-chat-image-visibility'
import { NativeChatMediaViewer } from '../../media/notes/NativeChatMediaViewer'
import { nominateNativeChatMediaViewerOpener } from '../../media/notes/use-native-chat-media-viewer-focus'
import { registerNativeChatImageAnnotate } from '../../media/images/native-chat-image-annotate'
import { nativeChatSentNotesNumberMax } from '../../media/notes/native-chat-media-notes'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  NativeChatUploadFailedAlert,
  NativeChatUploadPendingDisc,
  NativeChatUploadProgressRing
} from '../../files/NativeChatUploadProgressRing'
import { useIsNativeChatStagedFileInScope } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { retryNativeChatStagedUpload } from '@/store/native-chat/drafts/native-chat-staged-uploads'
import { useComposerUploadState } from '../uploads/native-chat-upload-refusal-copy'
import {
  copyableNativeChatImageSrc,
  keepPreviewOpenForChatMenu
} from '../../media/images/native-chat-image-copy'
import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '#shared/native-chat/input/composer/agent-inline-image-types'
import { isNativeChatPastedImagePath } from '#shared/native-chat/attachments/native-chat-image-label'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import { isAgentSessionAttachmentStorePath } from '#shared/agent-session/agent-session-attachments'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatImageNumberLabel } from '../../media/images/native-chat-image-label'

// Named annotations keep their filename and put the paste ID on the parent folder.
const NAMED_PASTE_FOLDER = /^orca-paste-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

type Props = {
  attachment: NativeChatComposerImageAttachment
  /** Structured-chat image position, shared by prompt chips and send markers. */
  number?: number
  /** Temporary uploads in text-only chats become inline files at their reserved text positions. */
  canReorder?: boolean
  reorderHint?: string
  /** The paired server the chat runs on; a file stored there is read back through it. */
  hostEnvironmentId?: string
  terminalHost?: NativeChatImageRuntimeContext
  /** The message box draft holding this chip. Set, Annotate puts a marked copy and its notes there;
   *  unset (the browser's annotation strip), it only views. */
  notesScopeKey?: string
  /** Absent where the image only shows, as an answer held to send later does. */
  onRemove?: (id: string) => void
}

export function NativeChatImageAttachmentPreview(props: Props): React.JSX.Element {
  const { attachment, number, onRemove } = props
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
  return <NativeChatImageThumbnail {...props} />
}

function ImageNumberBadge({ number }: { number?: number }): React.JSX.Element | null {
  if (number === undefined) {
    return null
  }
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-0.5 left-0.5 rounded-full bg-background/85 px-1 text-3xs font-medium text-foreground tabular-nums"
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
    <div data-composer-image={id} className="relative h-14 max-w-40 shrink-0">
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

function thumbnailDragProps(
  attachment: NativeChatComposerImageAttachment,
  enabled: boolean,
  reorderHint?: string
) {
  // A named drop can still resolve to a directory or file reference, even if it ends in .png.
  const draggable = enabled && attachment.pendingName === undefined
  const shortcut = draggable ? reorderHint : undefined
  return {
    'data-composer-image': enabled ? attachment.id : undefined,
    draggable,
    'aria-description': shortcut,
    'aria-keyshortcuts': shortcut ? 'Shift+ArrowLeft Shift+ArrowRight' : undefined,
    onDragStart(event: React.DragEvent<HTMLButtonElement>) {
      if (draggable && !event.defaultPrevented) {
        // Keep the thumbnail above the caret even for a full-resolution export.
        const rect = event.currentTarget.getBoundingClientRect()
        event.dataTransfer.setDragImage(
          event.currentTarget,
          event.clientX - rect.left,
          rect.height + 4
        )
      }
    }
  }
}

function NativeChatImageThumbnail({
  attachment,
  hostEnvironmentId,
  terminalHost,
  notesScopeKey,
  number,
  canReorder,
  reorderHint,
  onRemove
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [isOpen, setIsOpen] = useState(false)
  // Opened by Annotate (context menu): the viewer starts placing notes.
  const [annotatingOnOpen, setAnnotatingOnOpen] = useState(false)
  const [isNearViewport, setIsNearViewport] = useState(false)
  const thumbnailRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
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
  const {
    ctx: uploadCtx,
    state: uploadState,
    progress: uploadProgress,
    failed: uploadFailed,
    failedState: uploadFailedState
  } = useComposerUploadState(attachment.path || undefined)
  const stagedInScope = useIsNativeChatStagedFileInScope(notesScopeKey, attachment.path)
  const isPairedClientStagedImage = Boolean(hostEnvironmentId && notesScopeKey && stagedInScope)
  // A stored attachment is a path on the paired server, read back through that server.
  const readEnvironmentId =
    hostEnvironmentId &&
    isAgentSessionAttachmentStorePath(attachment.path) &&
    !(notesScopeKey && stagedInScope)
      ? hostEnvironmentId
      : undefined
  const expectedEnvironmentPairingRevision = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => {
      if (!readEnvironmentId) {
        return undefined
      }
      const environment = runtimeEnvironments.find((entry) => entry.id === readEnvironmentId)
      return listedRuntimeEnvironmentRevision(environment, readEnvironmentId)
    }
  )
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
  // A paired server's terminal chat attaches only files on that server; a local one reads its pastes this way.
  const onTerminalHost =
    terminalHost !== undefined &&
    !attachment.connectionId &&
    (terminalHost?.target.kind === 'environment' ||
      attachment.previewUrl !== undefined ||
      isNativeChatPastedImagePath(attachment.path) ||
      NAMED_PASTE_FOLDER.test(basename(dirname(attachment.path))))
  const local = useLocalImageSrcResult(
    !isPending && (isNearViewport || isOpen) ? localImagePathToSrc(attachment.path) : undefined,
    attachment.path,
    attachment.connectionId,
    onTerminalHost ? terminalHost : hostReadContext,
    // Why chat-image: a draft handed off from the host queue may carry paths a paired client chose.
    chatImageAccess()
  )
  const preview = useNativeChatImageOriginal(attachment.previewUrl)
  const file = useNativeChatImageThumbnail(
    local.src,
    !isPending && local.status !== 'failed',
    { targetWidth: 192, targetHeight: 192, crop: 'cover-center' },
    local.cacheKey
  )
  const [rejectedSrc, setRejectedSrc] = useState<string>()
  const [failedThumbnail, setFailedThumbnail] = useState<string>()
  const decodeFailed = local.src !== undefined && local.src === rejectedSrc
  const availableSrc = file.src && !file.previousSrc && !decodeFailed ? local.src : undefined
  const fileSrc = local.status === 'ready' ? availableSrc : undefined
  const fileThumbnail = file.src === failedThumbnail ? availableSrc : file.src
  const thumbnailSrc = decodeFailed ? preview.src : (fileThumbnail ?? preview.src)
  const coverFit = useContainCoverImage(
    thumbnailSrc,
    thumbnailSrc === fileThumbnail && file.contain
  )
  const imageExport = useNativeChatImageExport(thumbnailSrc, fileSrc)
  const fileKey = isPending ? null : (local.cacheKey ?? attachment.path)
  const readFailed = !isPending && (local.status === 'failed' || decodeFailed)
  const imageFailed = isPending ? preview.blocked : file.blocked || readFailed
  const canRetryRead = readFailed && local.cacheKey !== null
  const canRetryUpload = uploadFailedState && uploadCtx === null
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
  const drag = thumbnailDragProps(attachment, Boolean(canReorder && onRemove), reorderHint)
  // Notes go into this chat's message box as a marked copy and text; paired staged images stay view-only.
  const annotatable = Boolean(onRemove && notesScopeKey) && !isPending && !isPairedClientStagedImage
  const canAnnotate = annotatable && !isFile && !canRetryUpload
  const annotate = (): boolean => {
    if (!canAnnotate || !buttonRef.current) {
      return false
    }
    nominateNativeChatMediaViewerOpener(buttonRef.current)
    setAnnotatingOnOpen(true)
    setIsOpen(true)
    return true
  }
  useLayoutEffect(() => {
    registerNativeChatImageAnnotate(buttonRef.current, canAnnotate ? annotate : undefined)
  })

  return (
    <>
      <div
        ref={thumbnailRef}
        className={isFile ? 'relative h-14 w-40 max-w-full shrink-0' : 'relative size-14 shrink-0'}
      >
        <button
          ref={buttonRef}
          type="button"
          data-image-number={number}
          {...drag}
          aria-label={numberedLabel(
            number,
            isPending
              ? pendingLabel
              : uploadFailedState
                ? uploadCtx === null
                  ? `${label}: ${uploadFailedState.reason}`
                  : `${label}, not uploaded`
                : `${t('components.native-chat.composer.viewAttachment', 'View image')}: ${label}`,
            t
          )}
          aria-busy={isPending}
          disabled={!canRetryUpload && !thumbnailSrc && !canRetryRead}
          title={
            uploadFailedState && uploadCtx === null
              ? uploadFailedState.reason
              : uploadProgress !== undefined
                ? `${label} (${uploadProgress}%)`
                : drag.draggable && reorderHint
                  ? `${label}\n${reorderHint}`
                  : label
          }
          {...imageExport.buttonProps}
          onClick={() =>
            canRetryUpload ? retryNativeChatStagedUpload(attachment.path) : setIsOpen(true)
          }
          className={`relative flex size-full items-center justify-center overflow-hidden rounded-md border bg-chat-canvas transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&[draggable=true]]:cursor-grab data-dragging:opacity-40 data-drag-pair:ring-1 data-drag-pair:ring-theme-accent${uploadFailed ? ' border-destructive/70' : ' border-border'}`}
        >
          {isFile ? (
            <span className="flex w-full min-w-0 items-center gap-2 px-2 text-xs">
              <KindIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{attachment.pendingName}</span>
            </span>
          ) : thumbnailSrc ? (
            <img
              src={thumbnailSrc}
              alt={label}
              {...imageExport.imageProps}
              onLoad={(event) => {
                imageExport.imageProps.onLoad(event)
                coverFit.onLoad(event)
              }}
              onError={() => {
                if (fileSrc && thumbnailSrc !== fileSrc) {
                  setFailedThumbnail(thumbnailSrc)
                } else if (fileSrc) {
                  setRejectedSrc(fileSrc)
                }
              }}
              className={`size-full ${coverFit.contain ? 'object-contain' : 'object-cover'} transition-opacity duration-200${isPending || uploadProgress !== undefined || uploadFailed ? ' opacity-55' : ''}`}
            />
          ) : isPending ? (
            <NativeChatUploadPendingDisc />
          ) : (
            <KindIcon className="size-5 text-muted-foreground" />
          )}
          {imageExport.dragSource}
        </button>
        {isPending && thumbnailSrc ? (
          <NativeChatUploadPendingDisc className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
        ) : uploadFailed ? (
          <NativeChatUploadFailedAlert className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
        ) : (
          <NativeChatUploadProgressRing
            state={uploadState}
            label={label}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          />
        )}
        {uploadFailed ? null : <ImageNumberBadge number={number} />}
        {onRemove ? <RemoveAttachmentButton onRemove={() => onRemove(attachment.id)} /> : null}
      </div>
      <NativeChatMediaViewer
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) {
            setAnnotatingOnOpen(false)
          }
          setIsOpen(open)
        }}
        src={fileSrc ?? null}
        validatedSrc={fileSrc}
        validatedPreviewSrc={availableSrc ?? preview.src}
        refreshingSrc={local.status === 'loading' ? availableSrc : undefined}
        imageKey={JSON.stringify([attachment.id, notesScopeKey, fileKey])}
        imageFailed={imageFailed}
        onImageRejected={fileSrc && preview.src ? () => setRejectedSrc(fileSrc) : undefined}
        onRetryImage={local.cacheKey ? local.retry : undefined}
        title={label}
        source={{
          path: attachment.path,
          ...(attachment.connectionId ? { connectionId: attachment.connectionId } : {})
        }}
        opener={thumbnailRef}
        annotatable={annotatable}
        annotateHidden={isPairedClientStagedImage}
        startAnnotating={annotatingOnOpen}
        // Numbering goes on after the notes already in the message, as it does for a sent message.
        offset={
          isOpen && notesScopeKey
            ? nativeChatSentNotesNumberMax(readNativeChatComposerDraft(notesScopeKey).text)
            : 0
        }
        onInteractOutside={keepPreviewOpenForChatMenu}
        copySrc={copyableNativeChatImageSrc(fileSrc)}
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
