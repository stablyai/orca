import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '#shared/agent-session/failures/agent-session-failure-copy'

export const PROVIDER_EXIT_PIECES = {
  providerExitedRow: (values) =>
    translate(
      'components.native-chat.failureWords.providerExitedRow',
      COPY.providerExitedRow,
      values
    ),
  providerExitedRejection: (values) =>
    translate(
      'components.native-chat.failureWords.providerExitedRejection',
      COPY.providerExitedRejection,
      values
    ),
  providerExitedAnswer: (values) =>
    translate(
      'components.native-chat.failureWords.providerExitedAnswer',
      COPY.providerExitedAnswer,
      values
    ),
  toolFreeRunStopped: (values) =>
    translate(
      'components.native-chat.failureWords.toolFreeRunStopped',
      COPY.toolFreeRunStopped,
      values
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
