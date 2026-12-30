import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '../../../../../shared/agent-session/failures/agent-session-failure-copy'

export const PROVIDER_FAILURE_PIECES = {
  permissionCheckUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.permissionCheckUnavailable',
      COPY.permissionCheckUnavailable,
      values
    ),
  selectedModel: (values) =>
    translate('components.native-chat.failureWords.selectedModel', COPY.selectedModel, values),
  providerUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.providerUnavailable',
      COPY.providerUnavailable,
      values
    ),
  providerSafetyStopped: (values) =>
    translate(
      'components.native-chat.failureWords.providerSafetyStopped',
      COPY.providerSafetyStopped,
      values
    ),
  providerSafetyStoppedInChat: (values) =>
    translate(
      'components.native-chat.failureWords.providerSafetyStoppedInChat',
      COPY.providerSafetyStoppedInChat,
      values
    ),
  providerSafetyStoppedInGroup: (values) =>
    translate(
      'components.native-chat.failureWords.providerSafetyStoppedInGroup',
      COPY.providerSafetyStoppedInGroup,
      values
    ),
  replyDeclined: (values) =>
    translate('components.native-chat.failureWords.replyDeclined', COPY.replyDeclined, values),
  replyOutputLimit: (values) =>
    translate(
      'components.native-chat.failureWords.replyOutputLimit',
      COPY.replyOutputLimit,
      values
    ),
  replyContextCompacts: (values) =>
    translate(
      'components.native-chat.failureWords.replyContextCompacts',
      COPY.replyContextCompacts,
      values
    ),
  providerResponseFailed: (values) =>
    translate(
      'components.native-chat.failureWords.providerResponseFailed',
      COPY.providerResponseFailed,
      values
    ),
  providerResponseFailedQuoted: (values) =>
    translate(
      'components.native-chat.failureWords.providerResponseFailedQuoted',
      COPY.providerResponseFailedQuoted,
      values
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
