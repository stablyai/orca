import {
  addMobileNativeChatDraftImages,
  readMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { useCallback, useMemo } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type * as MediaPicker from '../../../../platform/media-picking/media-picker-contract'
import { takeMobileNativeChatDraftImage } from '../drafts/mobile-native-chat-draft-store'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { MobilePastedImages } from './mobile-native-chat-composer-paste'
import {
  MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS,
  mobileNativeChatImageWrites,
  pasteMobileNativeChatImagePaths
} from '../delivery/mobile-native-chat-image-send'
import {
  openMobileNativeChatSendBudget,
  type MobileNativeChatSendIntent,
  type MobileNativeChatSendOutcome
} from '../delivery/mobile-native-chat-send'
import {
  clearMobileNativeChatInputStale,
  markMobileNativeChatInputStale
} from '../delivery/mobile-native-chat-stale-input'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite
} from '../delivery/mobile-native-chat-terminal-write-lock'
import { useMobileNativeChatImageUpload } from './use-mobile-native-chat-image-upload'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import type { StructuredMobileSendAttachment } from '../delivery/use-mobile-structured-send-with-outcome'
import { sleep as defaultSleep } from '#shared/timers/sleep'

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
  readonly attachImage: (
    source: MediaPicker.MobileImageSource | MobilePastedImages
  ) => Promise<void>
  readonly removeAttachment: (id: string) => void
  /** A terminal-backed chat's Files and Videos: each streams to the host and its path joins the draft. */
  readonly attachFiles?: (from: MediaPicker.MobilePickedFileSource) => Promise<void>
  /** Ride any pending chips along with `text`, then submit; a rejected send keeps them. */
  readonly sendNativeChat: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
}

const NO_FILES: readonly PendingNativeChatFile[] = []
const notSent = () => translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
const notSentDisconnected = () =>
  translate('chat.sendError.notSentDisconnected', 'Message not sent (disconnected)')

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
  readSeededLaunchDraft,
  sleep = defaultSleep,
  ...upload
}: Args): MobileNativeChatImageAttachments {
  const images = useMobileNativeChatDraftInputs(scopeKey, 'images')
  const pending = useMobileNativeChatDraftInputs(scopeKey, 'pending')
  const attachments = useMemo(() => [...images], [images])

  const { attachImage } = useMobileNativeChatImageUpload({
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
        takeMobileNativeChatDraftImage(scopeKey, id)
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
        // Hold Send until all selected files finish uploading.
        const sentFiles = structuredNativeChat
          ? (queued?.files ?? files).filter(
              (file): file is PendingNativeChatFile & { path: string } => file.path !== null
            )
          : []
        const storedFiles = sentFiles.map(({ id, path }) => ({ kind: 'file' as const, id, path }))
        const hasAttachments = scope !== null && pendingImages.length + storedFiles.length > 0
        const sendIntent =
          hasAttachments && !queued
            ? { ...intent, carried: { images: pendingImages, files: sentFiles } }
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
          return outcome !== 'rejected'
        }
        if (pendingImages.length === 0 || !hasAttachments) {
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
        const imagePaths = pendingImages.map((attachment) => attachment.path)
        const followedByText = text.trim().length > 0
        const imageWrites = () => {
          inputWriteStarted = true
          return mobileNativeChatImageWrites(agent, imagePaths, followedByText).map(
            (write, index, { length }) => ({
              text: write,
              settleMs: index === length - 1 ? MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS : 0
            })
          )
        }
        // Paste paths never carry Enter; a partial one stays marked for the next send to clear.
        const pasteImages = async (): Promise<boolean> => {
          const seededLaunchDraft = readSeededLaunchDraft()
          const pasted = await pasteMobileNativeChatImagePaths({
            client,
            terminal: handle,
            agent,
            deviceToken: deviceTokenRef.current,
            imagePaths,
            followedByText,
            deadline,
            onWriteStarted: () => {
              inputWriteStarted = true
            },
            ...(seededLaunchDraft ? { seededText: seededLaunchDraft } : {})
          }).catch(() => false)
          if (pasted) {
            clearMobileNativeChatInputStale(handle)
            // Let the TUI absorb image paste before text/Enter.
            await sleep(MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS)
          }
          return pasted
        }
        const outcome = await baseSend(
          text,
          pendingImages.map((attachment) => attachment.previewUri),
          // Credit deliberate TUI settle back to the transport budget.
          deadline + MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS,
          undefined,
          sentAt,
          { ...sendIntent, pasteImages, imageWrites }
        )
        if (outcome !== 'accepted' && inputWriteStarted) {
          // Rejected or unknown text/Enter may orphan an already-pasted path; both outcomes require healing.
          markMobileNativeChatInputStale(handle)
        }
        return outcome !== 'rejected'
      } finally {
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
      onSendError,
      readSeededLaunchDraft,
      scopeKey,
      sleep,
      structuredNativeChat
    ]
  )

  return {
    phoneAttachments: Boolean(upload.attachmentSessionId),
    attachments,
    isAttaching: (pending ?? 0) > 0,
    attachImage,
    removeAttachment,
    sendNativeChat
  }
}
