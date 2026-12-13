export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

/** 'choose' opens the session picker on this computer; servers and phones treat it as 'ask'. */
export type ClaudeAccountSwitchSetting = ClaudeAccountSwitchRunningSessions | 'choose'

/** The policy a switch applies where no one can answer the picker. */
export function runningSessionsPolicy(
  setting: ClaudeAccountSwitchSetting | undefined
): ClaudeAccountSwitchRunningSessions {
  return setting === undefined || setting === 'choose' ? 'ask' : setting
}

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchSetting
}
