export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

export type ClaudeAccountSwitchSettings = {
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
}

/** On desktop, 'ask' means idle only. A paired client can narrow the desktop's restart choice. */
export function resolveClaudeTerminalSwitchPolicy(
  saved: ClaudeAccountSwitchRunningSessions | undefined,
  requested?: ClaudeAccountSwitchRunningSessions
): ClaudeAccountSwitchRunningSessions {
  if (requested === 'keep' || (saved !== 'ask' && saved !== 'restart')) {
    return 'keep'
  }
  return requested === 'ask' ? 'ask' : saved
}
