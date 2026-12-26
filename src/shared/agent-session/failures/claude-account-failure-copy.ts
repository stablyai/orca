import {
  CLAUDE_PROFILE_MISSING_MESSAGE,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE
} from '../../agent-accounts/claude/claude-profile-routing'

export const CLAUDE_ACCOUNT_FAILURE_COPY = {
  claudeAccountFolderMissing: CLAUDE_PROFILE_MISSING_MESSAGE,
  claudeAccountSetupFailed: CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  projectClaudeAccountPinned:
    "This project is pinned to a Claude account, which chats can't use yet. Open it in a terminal, or set the project's Claude account to Active or Ask in its settings."
} as const
