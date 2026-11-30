import {
  CLAUDE_PROFILE_MISSING_MESSAGE,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  claudeProfileLoginMismatchMessage
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isSameClaudeLogin, type ClaudeFolderLogin } from '../../sign-in/claude-account-folder'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

export function claudeProfileMissing(): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(CLAUDE_PROFILE_MISSING_MESSAGE), {
    reason: 'claudeAccountFolderMissing'
  })
}

/** The launch error when the folder holds another login than the account was saved as. */
export function claudeLoginMismatch(
  saved: { email: string; organizationUuid?: string | null } | undefined,
  login: ClaudeFolderLogin | null
): AgentSessionPreSpawnError | null {
  return saved && login && !isSameClaudeLogin(saved, login)
    ? claudeProfileLoginMismatch(saved.email, login.email)
    : null
}

function claudeProfileLoginMismatch(
  savedEmail: string,
  folderEmail: string
): AgentSessionPreSpawnError {
  const message = claudeProfileLoginMismatchMessage(savedEmail, folderEmail)
  return new AgentSessionPreSpawnError(new Error(message), {
    reason: 'claudeAccountFolderMissing'
  })
}

export function claudeProfileSetupFailed(): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE), {
    reason: 'claudeAccountSetupFailed'
  })
}
