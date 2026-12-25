import {
  CLAUDE_ACCOUNT_BINDING_UNAVAILABLE_MESSAGE,
  CLAUDE_PROFILE_MISSING_MESSAGE,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE
} from '../../agent-accounts/claude/claude-profile-routing'

/** What a chat says when the Claude account it runs on can't be used. */
export const AGENT_SESSION_CLAUDE_ACCOUNT_FAILURE_COPY = {
  claudeAccountFolderMissing: CLAUDE_PROFILE_MISSING_MESSAGE,
  claudeAccountSetupFailed: CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  claudeAccountBindingUnavailable: CLAUDE_ACCOUNT_BINDING_UNAVAILABLE_MESSAGE
} as const
