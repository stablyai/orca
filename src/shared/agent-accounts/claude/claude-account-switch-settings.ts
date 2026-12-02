export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
  /** Ask a terminal cut off mid-turn by a switch restart to carry on. Absent means off. */
  claudeAccountSwitchContinueBusySessions?: boolean
}
