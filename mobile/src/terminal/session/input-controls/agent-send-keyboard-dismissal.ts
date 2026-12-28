import type { AgentStatusEntry } from '../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import { isMobileTerminalTabRunningAgent } from '../../../session/tabs/mobile-terminal-tab-agent'

export type AgentSendKeyboardDismissalTab = {
  readonly type: string
  readonly title: string
  readonly agentStatus?: {
    readonly agentType?: AgentStatusEntry['agentType'] | null
    readonly state?: AgentStatusEntry['state']
  } | null
  readonly launchAgent?: TuiAgent | null
}

// iPadOS reports a hardware keyboard's shortcut bar (66-81pt) as the keyboard; the smallest typing keyboard (iPhone landscape) is ~160pt.
const MIN_TYPING_KEYBOARD_HEIGHT = 120

// Agent sends hand over the turn, so reveal the reply; shell commands keep the keyboard for command bursts.
// A hardware keyboard hides nothing, so its field keeps focus for the next message; an unmeasured (null) height still dismisses.
export function shouldDismissKeyboardAfterTerminalSend(
  tab: AgentSendKeyboardDismissalTab | null | undefined,
  accepted: boolean,
  softKeyboardHeight: number | null
): boolean {
  if (
    !accepted ||
    !tab ||
    tab.type !== 'terminal' ||
    (softKeyboardHeight !== null && softKeyboardHeight < MIN_TYPING_KEYBOARD_HEIGHT)
  ) {
    return false
  }
  return isMobileTerminalTabRunningAgent(tab)
}
