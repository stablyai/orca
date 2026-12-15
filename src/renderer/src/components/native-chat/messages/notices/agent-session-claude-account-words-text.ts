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
  claudeAccountBindingUnavailable: () =>
    translate(
      'components.native-chat.failureWords.claudeAccountBindingUnavailable',
      COPY.claudeAccountBindingUnavailable
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
