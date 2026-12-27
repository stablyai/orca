import type { ChatAccountSignIn } from '../../accounts/sign-in/use-chat-account-sign-in'
import type { MobileNativeChatImageAttachments } from './composer/attachments/use-mobile-native-chat-image-attachments'
import type { MobileNativeChatController } from './mobile-native-chat-controller-contract'
import type { MobileNativeChatStructuredComposer } from './composer/commands/mobile-native-chat-structured-composer'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import type { MobileNativeChatImageSource } from './visual/mobile-native-chat-image-preview'
import type { MobileNativeChatHostOutage } from './status/mobile-native-chat-host-outage'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileNativeChatInputLockReason } from './mobile-native-chat-view-props'

export type MobileNativeChatOverlayProps = {
  controller: MobileNativeChatController
  imageSource?: MobileNativeChatImageSource
  hostId?: string
  executionHost?: string
  /** The workspace's folder on its host; null until known, which leaves chat paths unchecked. */
  worktreePath: string | null
  worktreeHostId?: string | null
  connState: ConnectionState
  activeSessionTabId?: string | null
  /** `cwd` is the folder the chat runs in when its host pinned a workspace sub-folder. */
  onOpenFile?: (pathText: string, cwd?: string) => void
  images: MobileNativeChatImageAttachments
  structuredComposer?: MobileNativeChatStructuredComposer | null
  onMicPress: (() => void) | undefined
  micActive: boolean
  micStarting: boolean
  micProcessing: boolean
  dictationMode: string | undefined
  onMicPressIn: () => void
  onMicPressOut: () => void
  inputLockReason: MobileNativeChatInputLockReason | null
  sendErrorMessage: string | null
  onClearSendError: () => void
  /** Stable host/worktree/tab identity for accepted-send completion fencing. */
  sendSurfaceId: string
  sessionId: string | null
  getSendCompletionGeneration: () => number
  keyboardInset: number
  /** The Orca host that runs this chat, named for notices; null when unnamed. */
  hostName: string | null
  /** Opens the accounts of the host that runs this chat; absent when the phone can't reach them. */
  onOpenAccounts?: () => void
  /** Signs the chat's managed account in again on its host; absent where the phone can't. */
  accountSignIn?: ChatAccountSignIn
  onToast?: (message: string, durationMs?: number) => void
  /** Opens tapped links in Orca's browser; absent where the host can't open a browser tab. */
  onOpenUrlInOrca?: (url: string) => void
  linkOpenMode: MobileLinkOpenMode
  /** Opens a host terminal tab in this chat's workspace running `command`. */
  onRunInTerminal: (command: string) => void
  hostOutage?: MobileNativeChatHostOutage | null
}
