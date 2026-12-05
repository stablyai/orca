import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '../../../../../../shared/agent-session/failures/agent-session-failure-copy'

export const START_FAILURE_PIECES = {
  autoPermissionUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.autoPermissionUnavailable',
      COPY.autoPermissionUnavailable,
      values
    ),
  botToolsNeedStatusHooks: (values) =>
    translate(
      'components.native-chat.failureWords.botToolsNeedStatusHooks',
      COPY.botToolsNeedStatusHooks,
      values
    ),
  botToolsGatewayOutdated: (values) =>
    translate(
      'components.native-chat.failureWords.botToolsGatewayOutdated',
      COPY.botToolsGatewayOutdated,
      values
    ),
  savedConversationMissing: (values) =>
    translate(
      'components.native-chat.failureWords.savedConversationMissing',
      COPY.savedConversationMissing,
      values
    ),
  claudeBackgroundSessionOwned: () =>
    translate(
      'components.native-chat.failureWords.claudeBackgroundSessionOwned',
      COPY.claudeBackgroundSessionOwned
    ),
  providerStartFailed: (values) =>
    translate(
      'components.native-chat.failureWords.providerStartFailed',
      COPY.providerStartFailed,
      values
    ),
  couldNotStart: (values) =>
    translate('components.native-chat.failureWords.couldNotStart', COPY.couldNotStart, values),
  couldNotRestart: (values) =>
    translate('components.native-chat.failureWords.couldNotRestart', COPY.couldNotRestart, values),
  startTimedOut: (values) =>
    translate('components.native-chat.failureWords.startTimedOut', COPY.startTimedOut, values),
  startTimedOutKeepsHappening: () =>
    translate(
      'components.native-chat.failureWords.startTimedOutKeepsHappening',
      COPY.startTimedOutKeepsHappening
    ),
  sessionBackendChanged: () =>
    translate(
      'components.native-chat.failureWords.sessionBackendChanged',
      COPY.sessionBackendChanged
    ),
  selectionModelUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.selectionModelUnavailable',
      COPY.selectionModelUnavailable,
      values
    ),
  selectionModelUnavailableUntil: (values) =>
    translate(
      'components.native-chat.failureWords.selectionModelUnavailableUntil',
      COPY.selectionModelUnavailableUntil,
      values
    ),
  selectionEffortUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.selectionEffortUnavailable',
      COPY.selectionEffortUnavailable,
      values
    ),
  selectionEffortUnavailableUntil: (values) =>
    translate(
      'components.native-chat.failureWords.selectionEffortUnavailableUntil',
      COPY.selectionEffortUnavailableUntil,
      values
    ),
  signInChangedModel: (values) =>
    translate(
      'components.native-chat.failureWords.signInChangedModel',
      COPY.signInChangedModel,
      values
    ),
  signInChangedModelUnconfirmed: () =>
    translate(
      'components.native-chat.failureWords.signInChangedModelUnconfirmed',
      COPY.signInChangedModelUnconfirmed
    ),
  sessionRestoredWithHistory: (values) =>
    translate(
      'components.native-chat.failureWords.sessionRestoredWithHistory',
      COPY.sessionRestoredWithHistory,
      values
    ),
  sessionNotRestored: (values) =>
    translate(
      'components.native-chat.failureWords.sessionNotRestored',
      COPY.sessionNotRestored,
      values
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
