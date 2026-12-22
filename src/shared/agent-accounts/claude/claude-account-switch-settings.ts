export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
  /** Lets a chat moved onto the selected account continue there when another organization
   *  started it, sharing its history with that account. Absent means off. */
  claudeAccountSwitchAcrossOrganizations?: boolean
}
