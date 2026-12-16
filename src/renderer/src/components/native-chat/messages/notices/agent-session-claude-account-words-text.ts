// A Claude account a chat could not start on: its folder, its setup, or a bot's pinned account.

import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '../../../../../../shared/agent-session/failures/agent-session-failure-copy'

export const CLAUDE_ACCOUNT_FAILURE_PIECES = {
  claudeAccountFolderMissing: () =>
    translate(
      'components.native-chat.failureWords.claudeAccountFolderMissing',
      COPY.claudeAccountFolderMissing
    ),
  claudeAccountSetupFailed: () =>
    translate(
      'components.native-chat.failureWords.claudeAccountSetupFailed',
      COPY.claudeAccountSetupFailed
    ),
  claudeBotAccountUnavailable: () =>
    translate(
      'components.native-chat.failureWords.claudeBotAccountUnavailable',
      COPY.claudeBotAccountUnavailable
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
