import { translate } from '@/i18n/i18n'
import { wslBridgeOfflineRefusalText } from '@/runtime/errors/wsl-bridge-offline-refusal-text'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '../../../../../shared/agent-session/failures/agent-session-failure-copy'

export const START_FAILURE_PIECES = {
  pinnedAccountUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.pinnedAccountUnavailable',
      COPY.pinnedAccountUnavailable,
      values
    ),
  wslOffline: (values) => wslBridgeOfflineRefusalText('project', values, translate),
  wslDriveOffline: (values) => wslBridgeOfflineRefusalText('drive', values, translate),
  wslDriveWorkspaceOffline: (values) =>
    wslBridgeOfflineRefusalText('driveProject', values, translate),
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
  conversationHeldByOrcaServer: () =>
    translate(
      'components.native-chat.failureWords.conversationHeldByOrcaServer',
      COPY.conversationHeldByOrcaServer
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
  mcpServerFailed: (values) =>
    translate('components.native-chat.failureWords.mcpServerFailed', COPY.mcpServerFailed, values),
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
  sessionReplacedForMcpServers: () =>
    translate(
      'components.native-chat.failureWords.sessionReplacedForMcpServers',
      COPY.sessionReplacedForMcpServers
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
    ),
  agentSwitchUnavailable: (values) =>
    translate(
      'components.native-chat.failureWords.agentSwitchUnavailable',
      COPY.agentSwitchUnavailable,
      values
    ),
  agentSwitchNoAccount: (values) =>
    translate(
      'components.native-chat.failureWords.agentSwitchNoAccount',
      COPY.agentSwitchNoAccount,
      values
    ),
  agentSwitchDropsApprovals: (values) =>
    translate(
      'components.native-chat.failureWords.agentSwitchDropsApprovals',
      COPY.agentSwitchDropsApprovals,
      values
    ),
  agentSwitchFailed: (values) =>
    translate(
      'components.native-chat.failureWords.agentSwitchFailed',
      COPY.agentSwitchFailed,
      values
    )
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
