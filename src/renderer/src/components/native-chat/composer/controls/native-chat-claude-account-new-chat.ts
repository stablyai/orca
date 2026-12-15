import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import {
  armNextLaunchClaudeAccount,
  disarmNextLaunchClaudeAccount
} from '@/lib/agent-session/launch/structured-launch-claude-account'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'

/** Opens another Claude chat in this workspace that starts on `accountId`, beside this one; the
 *  project's default and this chat's account stay as they are. */
export function openNewClaudeChatOnAccount(worktreeId: string, accountId: string): void {
  armNextLaunchClaudeAccount(worktreeId, { kind: 'managed', accountId })
  const result = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    focusIntent: captureNativeChatComposerFocusIntent(),
    requestedSurface: 'chat',
    agent: 'claude',
    worktreeId
  })
  if (!result || 'refused' in result) {
    disarmNextLaunchClaudeAccount(worktreeId)
  }
}
