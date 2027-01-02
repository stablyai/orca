export type TerminalHeaderChatAction = 'show-terminal' | 'continue-in-chat' | 'resume-in-new-chat'

/** Which chat control the active pane header shows. Inactive panes stay quiet. */
export function terminalHeaderChatAction(input: {
  isActivePane: boolean
  canShowTerminal: boolean
  canContinueInChat: boolean
  canResumeInNewChat: boolean
}): TerminalHeaderChatAction | null {
  if (!input.isActivePane) {
    return null
  }
  if (input.canShowTerminal) {
    return 'show-terminal'
  }
  if (input.canContinueInChat) {
    return 'continue-in-chat'
  }
  if (input.canResumeInNewChat) {
    return 'resume-in-new-chat'
  }
  return null
}
