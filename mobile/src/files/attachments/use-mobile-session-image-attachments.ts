import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../../session/native-chat/composer/delivery/mobile-native-chat-send'
import type { StructuredMobileSendAttachment } from '../../session/native-chat/composer/delivery/use-mobile-structured-send-with-outcome'
import { useMemo } from 'react'
import { useMobileImageAttachment } from './use-mobile-image-attachment'
import {
  useMobileNativeChatImageAttachments,
  type MobileNativeChatImageAttachments
} from '../../session/native-chat/composer/attachments/use-mobile-native-chat-image-attachments'
import {
  useMobileNativeChatFileAttachments,
  type MobileNativeChatFileAttachments
} from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import { useMobileNativeChatTerminalFileAttachments } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-terminal-file-attachments'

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
  const attachTerminalFiles = useMobileNativeChatTerminalFileAttachments({
    client,
    terminal: structuredNativeChat ? null : activeHandle,
    scopeKey: nativeChatScopeKey,
    enabled: !structuredNativeChat && connState === 'connected',
    showToast
  })
  const images = useMobileNativeChatImageAttachments({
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
  const nativeChatImages = useMemo(
    () => (attachTerminalFiles ? { ...images, attachFiles: attachTerminalFiles } : images),
    [attachTerminalFiles, images]
  )
  return { ...terminalAttachments, nativeChatImages, nativeChatFiles }
}
