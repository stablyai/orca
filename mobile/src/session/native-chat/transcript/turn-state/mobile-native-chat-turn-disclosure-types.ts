import type { AgentSessionTurnRetryActivity } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type {
  NativeChatSettledTurns,
  NativeChatTurnStatus
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { MobileNativeChatRunPresentation } from '../projection/mobile-native-chat-run-descriptors'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import type { LiveLineExtras } from './mobile-native-chat-live-line-gate'

export type MobileNativeChatLiveLine = NativeChatLiveLine & LiveLineExtras

export type MobileNativeChatTurnDisclosureInput = {
  messages: readonly NativeChatMessage[]
  enabled: boolean
  isWorking: boolean
  workingStartedAt?: number | null
  settledTurns?: NativeChatSettledTurns | null
  turnJournal?: NativeChatTurnJournal | null
  thinking?: boolean
  activityText?: string | null
  retry?: AgentSessionTurnRetryActivity | null
  silentAgent?: string | null
  stopping?: boolean
  lineYields?: boolean
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  scopeKey: string
  /** Off when the desktop hides them, and in a bot's chat, whose own edits are scratch files: its workers do the code work. */
  showsTurnDiffs?: boolean
}

export type MobileNativeChatTurnDisclosureResult = {
  active: NativeChatTurnStatus | null
  presentation: MobileNativeChatRunPresentation
  activeActivityText: string | null
  onToggleTurn: (turnKey: string) => void
  resolveRow: (index: number, message: NativeChatMessage) => MobileNativeChatTurnRow
  listMessages: readonly NativeChatMessage[]
  waitingRows: readonly { item: NativeChatMessage; index: number }[]
  liveLine: MobileNativeChatLiveLine | null
  /** The gap above the live line or an unshown ask, under the last drawn row. */
  footerGap: number
  onToggleReasoning: (key: string) => void
  /** The turn whose record is not loaded, while its loaded rows are folded. */
  foldedPartialTurnKey: string | undefined
}
