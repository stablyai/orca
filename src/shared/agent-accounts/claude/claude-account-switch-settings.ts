export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
  /** The Claude account new chats of a project start under, by project id: a saved account's id or
   *  `system`. A project without one follows the selected account. */
  claudeAccountByProject?: Record<string, string>
}
