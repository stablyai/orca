import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

export type LiveLineExtras = {
  reasoningExpanded: boolean
  /** Nothing has answered the person's newest message yet: the line names the agent. */
  awaitsAgent: boolean
  /** Right under the live turn's line, across its hairline. */
  underTurnBar: boolean
  /** Only the bare fallback, which the turn line already says: drawn empty, its live region kept mounted. */
  hidden: boolean
}

/** The line draws while the host holds the opening send, before its turn record (as desktop). */
export function mobileLiveLineGate(
  enabled: boolean,
  isWorking: boolean,
  active: unknown,
  rows: readonly NativeChatMessage[],
  liveTurnKey: string | undefined,
  turnKeys: readonly (string | undefined)[]
): { working: boolean; awaitsAgent: boolean } {
  // The live turn is scanned only while the person's message is the newest row, never on a streamed frame.
  const prompt = enabled
    ? nativeChatUnansweredPrompt(rows, () =>
        nativeChatLiveTurnAnswered(rows, liveTurnKey, turnKeys)
      )
    : undefined
  return {
    // The host's working state alone, so Stop always ends the line.
    working: isWorking && (!enabled || active !== null || prompt !== undefined),
    awaitsAgent: prompt !== undefined
  }
}
