import { useCallback } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import { ImageLibraryPermissionError } from '../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../../session/native-chat/composer/delivery/mobile-native-chat-send'
import type { StructuredMobileSendAttachment } from '../../session/native-chat/composer/delivery/use-mobile-structured-send-with-outcome'
import { useMobileImageAttachment } from './use-mobile-image-attachment'
import {
  useMobileNativeChatImageAttachments,
  type MobileNativeChatImageAttachments
} from '../../session/native-chat/composer/attachments/use-mobile-native-chat-image-attachments'
import {
  useMobileNativeChatFileAttachments,
  type MobileNativeChatFileAttachments
} from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'

type CurrentRef<T> = { readonly current: T }

type Args = {
  readonly agent?: string | null
  readonly client: RpcClient | null
  readonly activeHandle: string | null
  readonly activeHandleRef: CurrentRef<string | null>
  readonly activeTabId: string | null
  readonly activeTabIdRef: CurrentRef<string | null>
  readonly canSend: boolean
  readonly connState: ConnectionState
  readonly deviceTokenRef: CurrentRef<string | null>
  readonly nativeChatScopeKey: string | null
  readonly nativeChatInputLeaseReady: boolean
  /** False when only memory names the agent: the pane may be a bare shell, so images never send. */
  readonly nativeChatAgentConfirmed: boolean
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly beforeTerminalSend: (terminal: string) => Promise<boolean>
  // Preserve unknown delivery for stale-input healing and share the image action’s deadline with its text send.
  readonly nativeChatBaseSend: (
    text: string,
    images?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
  readonly structuredNativeChat: boolean
  readonly phoneAttachments: boolean
  readonly nativeChatSessionId: string | null
  // Size the leading clear from parked launch context so earlier multiline draft text cannot join images.
  readonly readSeededLaunchDraft: () => string | null
  readonly showToast: (message: string, durationMs?: number) => void
  readonly onNativeChatSendError: (message: string) => void
  readonly onUploadStart: () => void
  readonly onError: () => void
}

// Share upload wiring across immediate terminal paste, deferred chat chips and host-owned structured files.
export function useMobileSessionImageAttachments({
  client,
  agent,
  activeHandle,
  activeHandleRef,
  activeTabId,
  activeTabIdRef,
  canSend,
  connState,
  deviceTokenRef,
  nativeChatScopeKey,
  nativeChatInputLeaseReady,
  nativeChatAgentConfirmed,
  getActiveWorktreeConnectionId,
  beforeTerminalSend,
  nativeChatBaseSend,
  structuredNativeChat,
  phoneAttachments,
  nativeChatSessionId,
  readSeededLaunchDraft,
  showToast,
  onNativeChatSendError,
  onUploadStart,
  onError
}: Args): ReturnType<typeof useMobileImageAttachment> & {
  nativeChatImages: MobileNativeChatImageAttachments
  nativeChatFiles: MobileNativeChatFileAttachments
} {
  const terminalAttachments = useMobileImageAttachment({
    client,
    agent,
    activeHandle,
    activeHandleRef,
    activeTabId,
    activeTabIdRef,
    canSend,
    connState,
    deviceTokenRef,
    beforeTerminalSend,
    getActiveWorktreeConnectionId,
    showToast,
    onUploadStart,
    onError
  })
  const nativeChatFiles = useMobileNativeChatFileAttachments({
    client,
    sessionId: structuredNativeChat ? nativeChatSessionId : null,
    scopeKey: nativeChatScopeKey,
    enabled: structuredNativeChat && connState === 'connected',
    showToast
  })
  const nativeChatImages = useMobileNativeChatImageAttachments({
    client,
    agent,
    activeHandleRef,
    deviceTokenRef,
    getActiveWorktreeConnectionId,
    connState,
    scopeKey: nativeChatScopeKey,
    enabled: structuredNativeChat
      ? connState === 'connected'
      : nativeChatInputLeaseReady && nativeChatAgentConfirmed,
    structuredNativeChat,
    attachmentSessionId: structuredNativeChat && phoneAttachments ? nativeChatSessionId : null,
    files: nativeChatFiles.files,
    onFilesSent: nativeChatFiles.removeFiles,
    showToast,
    onSendError: onNativeChatSendError,
    baseSend: nativeChatBaseSend,
    readSeededLaunchDraft,
    onUploadStart,
    onError
  })
  const picker = useMediaPicker()
  const { attachImage: attachNativeChatImage, attachStreamedFiles } = nativeChatImages
  const { attachPickedFiles } = nativeChatFiles
  const attachGallery = useCallback(async (): Promise<void> => {
    try {
      const { images, videos } = await picker.pickGallery()
      if (videos.length > 0) {
        // A structured chat keeps videos as chat files; a terminal-backed chat sends their paths.
        void (attachPickedFiles ?? attachStreamedFiles)(videos)
      }
      if (images.length > 0) {
        await attachNativeChatImage({ prepared: images })
      }
    } catch (error) {
      showToast(
        error instanceof ImageLibraryPermissionError
          ? translate('chat.useImageUpload.permissionDenied', 'Photo permission denied')
          : error instanceof Error
            ? error.message
            : String(error)
      )
    }
  }, [attachNativeChatImage, attachPickedFiles, attachStreamedFiles, picker, showToast])
  return {
    ...terminalAttachments,
    nativeChatImages: { ...nativeChatImages, attachGallery },
    nativeChatFiles
  }
}
