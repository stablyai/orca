import type { TextInputInstance } from 'react-native'
import type { NativeChatSendFollowUp } from '../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatSkillDiscoverySnapshot } from '../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatContextUsageSummary } from '../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import type { ComposerRoomMention } from './menus/MobileNativeChatComposerMenu'
import type { MobileNativeChatSessionOptionPickersProps } from '../input/session-options/MobileNativeChatSessionOptionPickers'
import type { PendingNativeChatFile } from './attachments/mobile-native-chat-file-attachment'
import type { PendingNativeChatImage } from './attachments/mobile-native-chat-image-attachment'
import type { MobilePastedImages } from './attachments/mobile-native-chat-composer-paste'
import type { MobileNativeChatSendIntent } from './delivery/mobile-native-chat-send'
import type { MobileNativeChatMicProps } from './dictation/MobileNativeChatComposerMic'
import type { MobileNativeChatStructuredComposer } from './commands/mobile-native-chat-structured-composer'
import type { MobileNativeChatSteerHead } from './menus/use-mobile-native-chat-composer-tray'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileNativeChatImageSource } from '../visual/mobile-native-chat-image-preview'

export const NO_FILE_PATHS: string[] = []
export const NO_ATTACHMENTS: PendingNativeChatImage[] = []
export const NO_FILES: PendingNativeChatFile[] = []

export function composerPlaceholder(
  goalPlaceholder: string | null | undefined,
  placeholder: string | null | undefined,
  mentionBots: { bots: readonly unknown[] } | null | undefined,
  t: Translate
): string {
  const hasMentionBots = mentionBots != null && mentionBots.bots.length > 0
  return (
    goalPlaceholder ??
    placeholder ??
    (hasMentionBots
      ? t(
          'bots.chat.mentionPlaceholder',
          'Ask anything, @ to mention bots or files, / for commands'
        )
      : t('chat.composer.placeholder', 'Ask anything, @ to mention files, / for commands'))
  )
}

export type MobileNativeChatComposerProps = MobileNativeChatMicProps & {
  roomReplies?: React.ReactNode
  // Applies dictation's edit to the draft this composer shows; false when it can no longer take it.
  insertDictation?: (insert: (draft: string) => string) => boolean | void
  draftScopeKey?: string | null
  editSession?: {
    cancel: () => void
    refuseCommand: (text: string) => boolean
    locked: boolean
    interactionModeSupported?: boolean
  }
  onPickSkill?: (skill: { name: string; token: string; path?: string }) => void
  inputRef?: React.RefObject<TextInputInstance | null>
  // Terminal-backed chats keep curated commands and image-only attachment actions.
  structured?: MobileNativeChatStructuredComposer | null
  value: string
  onChangeText: (text: string) => void
  onSend: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
  /** While the agent works on a host that queues: what a tap on Send does and whether holding it offers the other way; null otherwise. */
  sendFollowUp?: NativeChatSendFollowUp | null
  /** Cmd/Ctrl+Enter on an empty composer: steers the head queued card, or with no turn running sends it. */
  steerHead?: MobileNativeChatSteerHead
  /** Changes whenever the route focuses a different chat composer surface. */
  sendSurfaceId: string
  /** Reads the retained route's focus generation without forcing a screen render. */
  getSendCompletionGeneration: () => number
  getComposerEditGeneration: () => number
  agent?: string | null
  sessionOptions?: MobileNativeChatSessionOptionPickersProps | null
  /** A structured chat's context-window readout; null hides the ring. */
  contextUsage?: NativeChatContextUsageSummary | null
  onAttachImage?: () => void
  /** Images pasted into the field attach like a Photos pick. */
  onPasteImages?: (paste: MobilePastedImages) => void
  attachments?: PendingNativeChatImage[]
  /** Fallback host image source for composers mounted outside MobileNativeChatRowOverlaysHost. */
  imageSource?: MobileNativeChatImageSource
  onRemoveAttachment?: (id: string) => void
  isAttaching?: boolean
  disabled?: boolean
  readOnly?: boolean
  /** The desktop is out: typing and Send (which queues) still work; attaching and dictation can't. */
  offline?: boolean
  /** Only Send is unavailable; typing, dictation and attachments still edit the draft. */
  sendDisabled?: boolean
  placeholder?: string
  /** Suggested next message shown as ghost text when empty; swipe left-to-right accepts it into the draft. */
  promptSuggestion?: string | null
  filePaths?: string[]
  /** Set in a room: `@` lists these members instead of files. */
  roomMentions?: readonly ComposerRoomMention[]
  onNeedFiles?: (query: string) => void
  /** How a picked file is written when the chat runs in a workspace sub-folder; absent keeps the
   *  workspace-relative default. */
  fileReference?: (path: string) => string | undefined
  /** The host's disk-scanned skills, loaded once a skill trigger opens. */
  skillDiscovery?: NativeChatSkillDiscoverySnapshot
  onNeedSkills?: () => void
  /** Set while the agent can be stopped; Stop takes Send's slot when Send can't deliver. */
  stop?: { onStop?: () => void; held: boolean } | null
  /** At the screen's bottom edge: even margins and bottom corners that follow the screen's. */
  fitScreenCorners?: boolean
  /** On the iPhone Duo: whether the chat runs across the status column, and the switch for it. */
  widthToggle?: { expanded: boolean; onToggle: () => void } | null
}
