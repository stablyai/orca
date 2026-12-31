import type { NativeChatLaunchToolbar } from './composer/native-chat-composer-types'
import type { ImeDeferredSubmission } from './composer/editor/use-deferred-ime-clear'
import type { NativeChatComposerInput } from './composer/editor/native-chat-composer-input'
import type { NativeChatAddressPreviews } from './attachments/previews/NativeChatAddressPreviews'
import type { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { ComposerAutocomplete } from '../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatMentionFiles } from './composer/pickers/use-native-chat-mention-files'
import type { NativeChatComposerNotice } from './composer/controls/native-chat-composer-notice'
import type { NativeChatContextUsageSummary } from '../../../../shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatAfterStopSend } from './composer/submit/native-chat-composer-target'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatComposerGoalMode } from './composer/submit/use-native-chat-composer-submit'
import type { NativeChatFollowUpBehavior } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatSteerChordPreview } from '../../../../shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import type { NativeChatImageRuntimeContext } from './media/images/native-chat-image-runtime-context'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import type { NativeChatOptionPickerRequest } from './session/options/controls/native-chat-option-picker-request'
import type { NativeChatHarnessSwitchControl } from './session/options/structured/use-native-chat-harness-switch'

export type NativeChatComposerFieldProps = {
  editSession?: { cancel: () => void; saveBlockedReason?: string }
  /** Own draft persistence and native-drop routing by this pane so drops cannot land in another composer. */
  draftScopeKey: string
  positionTarget?: string
  textareaRef: React.RefObject<NativeChatComposerInput | null>
  draft: string
  disabled: boolean
  hasPty: boolean
  canSend: boolean
  /** Replaces the default placeholder and any suggestion: why input is unavailable. */
  placeholderHint?: string | undefined
  /** A room's hint, shown only while there is no prompt suggestion to show (and take with Tab). */
  idleHint?: string | undefined
  /** The agent's suggested next prompt, shown in the placeholder's place; Tab takes it. */
  promptSuggestion?: string | undefined
  autocomplete: ComposerAutocomplete
  mentionFiles: NativeChatMentionFiles
  activeSuggestion: number
  notices: readonly NativeChatComposerNotice[]
  imageAttachments: readonly NativeChatComposerImageAttachment[]
  addressPreviews?: React.ComponentProps<typeof NativeChatAddressPreviews>
  /** A structured chat numbers its images, as its chips in the prompt read. */
  numberImages?: boolean
  acceptsImages?: boolean
  /** The paired server a structured chat runs on, which reads back files stored there. */
  attachmentEnvironmentId?: string
  terminalHost?: NativeChatImageRuntimeContext
  sendButtonDisabled: boolean
  /** Why the send button is disabled, when the user can do something about it. */
  sendBlockedReason?: string | null
  /** Send was taken and is still going out: the button shows it working. */
  sendPending?: boolean
  isWorking: boolean
  /** The draft holds text or images, so Send takes Stop's place while the agent works. */
  hasDraft?: boolean
  /** While the agent works: what Cmd/Ctrl+Enter would do instead of a plain send, when it differs. */
  alternateSend?: NativeChatFollowUpBehavior
  /** This client's Stop request is in flight: the Stop control is disabled and says so. */
  isStopping?: boolean
  /** Escape was pressed once: a toast says a second press stops the turn. */
  escapeStopArmed?: boolean
  /** After Stop, describe whether the host queues the next message as a card or holds the send. */
  afterStop?: NativeChatAfterStopSend
  attachDisabled: boolean
  dictationDisabled: boolean
  isDictating: boolean
  isDictationHoldMode: boolean
  imeEnterGesture: ReturnType<typeof useImeEnterGestureOwnership>
  /** Text an accepted send took while an IME composition owned the field. */
  composingSubmissionRef?: React.RefObject<ImeDeferredSubmission | null>
  onDraftChange: (value: string, element: NativeChatComposerInput) => void
  onTextareaSelect: (element: NativeChatComposerInput) => void
  onKeyDown: React.KeyboardEventHandler<HTMLElement>
  onImeSettled: (element: NativeChatComposerInput) => void
  onPaste: React.ClipboardEventHandler<HTMLElement>
  pickerListboxId: string
  onChoosePickerItem: (item: NativeChatPickerItem) => void
  onRetrySkills: () => void
  onChooseMentionFile: (path: string) => void
  /** The pointer moved onto an `@` row, which takes the one highlight. */
  onHoverMentionOption?: (index: number) => void
  onRemoveImageAttachment: (id: string) => void
  onAttach: () => void
  onDictationToggle: () => void
  onDictationHoldStart: () => void
  onDictationHoldEnd: () => void
  onSend: () => void
  /** Held Cmd/Ctrl: Send shows, and a click runs, what Cmd/Ctrl+Enter would do. */
  steerPreview?: NativeChatSteerChordPreview | null
  steerInterrupts?: boolean
  onSteerPreview?: () => void
  onStop?: () => void
  sessionOptionsSurface: SessionOptionsSurface | null
  sessionOptionsSnapshot: SessionOptionDescriptor[]
  contextUsage?: NativeChatContextUsageSummary | null
  sessionOptionsPickerRequest?: NativeChatOptionPickerRequest | null
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  goalMode?: NativeChatComposerGoalMode
  agent?: string
  launchPrompt?: { placeholder: string; toolbar?: NativeChatLaunchToolbar }
  workspaceFooter?: React.ReactNode
  /** Send opens `/btw` and `/side` drafts as side chats here. */
  sideChat?: boolean
}
