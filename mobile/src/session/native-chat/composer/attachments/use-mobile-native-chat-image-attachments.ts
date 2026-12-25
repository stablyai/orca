import {
  addMobileNativeChatDraftImages,
  readMobileNativeChatDraftInputs,
  removeMobileNativeChatDraftImages,
  returnMobileNativeChatDraftAttachments,
  useMobileNativeChatDraftInputs,
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { useCallback, useMemo } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type {
  MobileImageSource,
  MobilePickedFileSource
} from '../../../../platform/media-picking/media-picker-contract'
import { takeMobileNativeChatDraftImage } from '../drafts/mobile-native-chat-draft-store'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { MobilePastedImages } from './mobile-native-chat-composer-paste'
import {
  MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS,
  pasteMobileNativeChatImagePaths
} from '../delivery/mobile-native-chat-image-send'
import {
  openMobileNativeChatSendBudget,
  type MobileNativeChatSendIntent,
  type MobileNativeChatSendOutcome
} from '../delivery/mobile-native-chat-send'
import {
  clearMobileNativeChatInputStale,
  healMobileNativeChatStaleInput,
  isMobileNativeChatInputStale,
  markMobileNativeChatInputStale
} from '../delivery/mobile-native-chat-stale-input'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite
} from '../delivery/mobile-native-chat-terminal-write-lock'
import { useMobileNativeChatImageUpload } from './use-mobile-native-chat-image-upload'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import type { StructuredMobileSendAttachment } from '../delivery/use-mobile-structured-send-with-outcome'

type CurrentRef<T> = { readonly current: T }
type ShowToast = (message: string, durationMs?: number) => void

type Args = {
  readonly agent?: string | null
  readonly client: RpcClient | null
  readonly activeHandleRef: CurrentRef<string | null>
  readonly deviceTokenRef: CurrentRef<string | null>
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly connState: ConnectionState
  /** Identity of the active composer surface (same key shape as the drafts hook):
   *  chips are scoped to the tab that picked them, so a tab switch cannot ride
   *  one tab's image into another tab's terminal. Null disables attaching. */
  readonly scopeKey: string | null
  /** The native-chat input lease is ready — same gate `handleNativeChatSend` uses. */
  readonly enabled: boolean
  readonly showToast: ShowToast
  /** Send failures go to the composer's inline banner, not the toast — the same
   *  channel the controller's own rejections use, so one failure paints once. */
  readonly onSendError: (message: string) => void
  /** The plain text send (controller.handleNativeChatSendWithOutcome); wrapped so
   *  images ride along. The optional URIs drive the optimistic echo's thumbnails.
   *  Must preserve 'unknown': after a successful paste, an ambiguously-delivered
   *  text+Enter may have left the image on the input line, which needs healing.
   *  Accepts this action's budget so the text body draws from what the paste left
   *  rather than opening a second one, and its press time, which the echo shows. */
  readonly baseSend: (
    text: string,
    imagePreviewUris?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
  /** Structured sessions send attachments without the terminal paste path. */
  readonly structuredNativeChat: boolean
  readonly attachmentSessionId: string | null
  /** A structured chat's stored files ride the next send beside its images. */
  readonly files?: readonly PendingNativeChatFile[]
  /** Drops the files a send carried once the host took it. */
  readonly onFilesSent?: (ids: readonly string[], owner: MobileNativeChatDraftDestination) => void
  /** Launch-context text parked on the agent's TUI input line, or null. The
   *  paste's leading clear must cover every line of it, or the draft's earlier
   *  lines survive and ride along with the image. */
  readonly readSeededLaunchDraft: () => string | null
  readonly onUploadStart?: () => void
  readonly onError?: () => void
  // Injected so the settle between image paste and submit is instant in tests.
  readonly sleep?: (ms: number) => Promise<void>
}

export type MobileNativeChatImageAttachments = {
  readonly phoneAttachments: boolean
  /** Pending chips for the active scope (tab) only. */
  readonly attachments: PendingNativeChatImage[]
  readonly isAttaching: boolean
  readonly attachImage: (source: MobileImageSource | MobilePastedImages) => Promise<void>
  readonly removeAttachment: (id: string) => void
  /** A terminal-backed chat's Files and Videos: each streams to the host and its path joins the draft. */
  readonly attachFiles?: (from: MobilePickedFileSource) => Promise<void>
  /** Ride any pending images along with `text`, then submit; clears the sent
   *  chips (and only those) once the send is accepted. */
  readonly sendNativeChat: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
}

const NO_FILES: readonly PendingNativeChatFile[] = []
// Images riding a send, by terminal: removing one leaves the text as sent, or the draft won't clear.
// Module scope, as the send outlives its screen.
const sendingImageIds = new Map<string | null, readonly string[]>()
const notSent = () => translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
const notSentDisconnected = () =>
  translate('chat.sendError.notSentDisconnected', 'Message not sent (disconnected)')

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function useMobileNativeChatImageAttachments({
  client,
  agent,
  activeHandleRef,
  deviceTokenRef,
  getActiveWorktreeConnectionId,
  connState,
  scopeKey,
  enabled,
  onSendError,
  baseSend,
  structuredNativeChat,
  files = NO_FILES,
  onFilesSent,
  readSeededLaunchDraft,
  sleep = defaultSleep,
  ...upload
}: Args): MobileNativeChatImageAttachments {
  const images = useMobileNativeChatDraftInputs(scopeKey, 'images')
  const pending = useMobileNativeChatDraftInputs(scopeKey, 'pending')
  const attachments = useMemo(() => [...images], [images])

  const { attachImage, isAttaching } = useMobileNativeChatImageUpload({
    client,
    activeHandleRef,
    getActiveWorktreeConnectionId,
    connState,
    scopeKey,
    structuredNativeChat,
    ...upload,
    onImagesUploaded: addMobileNativeChatDraftImages
  })

  const removeAttachment = useCallback(
    (id: string): void => {
      if (scopeKey) {
        const riding = [...sendingImageIds.values()].some((ids) => ids.includes(id))
        takeMobileNativeChatDraftImage(scopeKey, id, !riding)
      }
    },
    [scopeKey]
  )

  const sendNativeChat = useCallback(
    async (text: string, intent?: MobileNativeChatSendIntent): Promise<boolean> => {
      // Serialize clear/paste/submit ownership per terminal while allowing other
      // tabs to send. Shared with the prompt-card writes (answer/permission), so
      // a card tap can't interleave into a mid-flight paste sequence either.
      const operationTerminal = activeHandleRef.current
      if (operationTerminal && !acquireMobileNativeChatTerminalWrite(operationTerminal)) {
        onSendError(notSent())
        return false
      }
      // Use one action budget across paste, settle and text so per-leg clocks cannot double the composer lock.
      const deadline = openMobileNativeChatSendBudget()
      const sentAt = Date.now()
      try {
        const scope = scopeKey
        // A queued message carries its own chips; the composer's are a later draft.
        const queued = intent?.queued
        if (!queued && (readMobileNativeChatDraftInputs(scope).pending ?? 0) > 0) {
          return false
        }
        const pendingImages = queued ? queued.images : attachments
        const sentImageIds = pendingImages.map((attachment) => attachment.id)
        sendingImageIds.set(operationTerminal, sentImageIds)
        // Hold Send until all selected files finish uploading.
        const sentFiles = structuredNativeChat
          ? (queued?.files ?? files).filter(
              (file): file is PendingNativeChatFile & { path: string } => file.path !== null
            )
          : []
        const storedFiles = sentFiles.map(({ id, path }) => ({ kind: 'file' as const, id, path }))
        const hasAttachments = scope !== null && pendingImages.length + storedFiles.length > 0
        const destination =
          scope && hasAttachments && !queued ? mobileNativeChatDraftDestination(scope) : null
        // An unconfirmed send's text returns to the composer later; bring back the chips it carried too.
        const sendIntent = destination
          ? {
              ...intent,
              carried: { images: pendingImages, files: sentFiles },
              onHandBack: () =>
                returnMobileNativeChatDraftAttachments(destination, pendingImages, sentFiles)
            }
          : intent
        if (structuredNativeChat && hasAttachments) {
          if (!client || !enabled || connState !== 'connected') {
            onSendError(notSentDisconnected())
            return false
          }
          const previews = pendingImages.map((attachment) => attachment.previewUri)
          const sendAttachments = [...pendingImages, ...storedFiles]
          const outcome = await baseSend(
            text,
            previews,
            deadline,
            sendAttachments,
            undefined,
            sendIntent
          )
          if (outcome !== 'rejected' && destination?.active) {
            removeMobileNativeChatDraftImages(destination, sentImageIds)
            onFilesSent?.(
              storedFiles.map((file) => file.id),
              destination
            )
          }
          return outcome !== 'rejected'
        }
        if (pendingImages.length === 0 || !hasAttachments) {
          // Heal stale paste before text-only sends; on failure retain the marker and submit no text.
          const staleTerminal = activeHandleRef.current
          if (staleTerminal && isMobileNativeChatInputStale(staleTerminal)) {
            // Healing writes also need the input lease; retry once ready instead of latching every subsequent send as failed.
            if (!client || !enabled || connState !== 'connected') {
              onSendError(notSentDisconnected())
              return false
            }
            const healed = await healMobileNativeChatStaleInput({
              client,
              terminal: staleTerminal,
              deviceToken: deviceTokenRef.current,
              deadline
            })
            // Abort after a tab switch during clear rather than sending text to a different terminal.
            if (!healed || activeHandleRef.current !== staleTerminal) {
              onSendError(notSent())
              return false
            }
          }
          const outcome = await (intent
            ? baseSend(text, undefined, deadline, undefined, sentAt, intent)
            : baseSend(text, undefined, deadline, undefined, sentAt))
          return outcome !== 'rejected'
        }
        const handle = activeHandleRef.current
        if (!client || !handle || !enabled || connState !== 'connected') {
          onSendError(notSentDisconnected())
          return false
        }
        let inputWriteStarted = false
        try {
          const seededLaunchDraft = readSeededLaunchDraft()
          const pasted = await pasteMobileNativeChatImagePaths({
            client,
            terminal: handle,
            agent,
            deviceToken: deviceTokenRef.current,
            imagePaths: pendingImages.map((attachment) => attachment.path),
            followedByText: text.trim().length > 0,
            deadline,
            onWriteStarted: () => {
              inputWriteStarted = true
            },
            ...(seededLaunchDraft ? { seededText: seededLaunchDraft } : {})
          })
          if (!pasted) {
            if (inputWriteStarted) {
              markMobileNativeChatInputStale(handle)
            }
            onSendError(notSent())
            return false
          }
          clearMobileNativeChatInputStale(handle)
          // Let the TUI absorb image paste before text/Enter; pass local previews to the optimistic echo.
          await sleep(MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS)
          // Credit deliberate TUI settle back to the transport budget.
          const textDeadline = deadline + MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS
          // Abort if the target changed during settle; retain scoped chips and let retry clear the stale paste.
          if (activeHandleRef.current !== handle) {
            markMobileNativeChatInputStale(handle)
            onSendError(notSent())
            return false
          }
          const outcome = await baseSend(
            text,
            pendingImages.map((attachment) => attachment.previewUri),
            textDeadline,
            undefined,
            sentAt,
            sendIntent
          )
          if (outcome !== 'accepted') {
            // Rejected or unknown text/Enter may orphan an already-pasted path; both outcomes require healing.
            markMobileNativeChatInputStale(handle)
          }
          if (outcome !== 'rejected' && destination?.active) {
            // Drop only chips in this send, including unknown delivery to avoid duplicate retries; preserve newly attached chips.
            removeMobileNativeChatDraftImages(destination, sentImageIds)
          }
          return outcome !== 'rejected'
        } catch {
          // Only attempted writes can leave partial input for the next action to heal.
          if (inputWriteStarted) {
            markMobileNativeChatInputStale(handle)
          }
          onSendError(notSent())
          return false
        }
      } finally {
        sendingImageIds.delete(operationTerminal)
        if (operationTerminal) {
          releaseMobileNativeChatTerminalWrite(operationTerminal)
        }
      }
    },
    [
      activeHandleRef,
      attachments,
      baseSend,
      client,
      connState,
      agent,
      deviceTokenRef,
      enabled,
      files,
      onFilesSent,
      onSendError,
      readSeededLaunchDraft,
      scopeKey,
      sleep
    ]
  )

  return {
    phoneAttachments: Boolean(upload.attachmentSessionId),
    attachments,
    isAttaching: isAttaching || (pending ?? 0) > 0,
    attachImage,
    removeAttachment,
    sendNativeChat
  }
}
