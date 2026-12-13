export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

/** 'choose' opens the session picker on this computer; servers and phones treat it as 'ask'. */
export type ClaudeAccountSwitchSetting = ClaudeAccountSwitchRunningSessions | 'choose'

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchSetting
}
