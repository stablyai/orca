import { nativeChatUnansweredPrompt } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

export type LiveLineExtras = {
  reasoningExpanded: boolean
  /** Nothing has answered the person's newest message yet: the line names the agent. */
  awaitsAgent: boolean
}

/** A send not answered yet already works the chat, before the host's turn record (as desktop). */
export function mobileLiveLineGate(
  enabled: boolean,
  isWorking: boolean,
  active: unknown,
  rows: readonly NativeChatMessage[],
  liveTurnKey: string | undefined,
  turnKeys: readonly (string | undefined)[]
): { working: boolean; awaitsAgent: boolean } {
  const prompt = enabled
    ? nativeChatUnansweredPrompt(rows, { key: liveTurnKey, turnKeys })
    : undefined
  const busy = isWorking || prompt?.pendingSend === 'active'
  return {
    working: busy && (!enabled || active !== null || prompt !== undefined),
    awaitsAgent: prompt !== undefined
  }
}
