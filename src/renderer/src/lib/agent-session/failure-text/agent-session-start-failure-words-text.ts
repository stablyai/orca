import { translate } from '@/i18n/i18n'
import { wslBridgeOfflineRefusalText } from '@/runtime/errors/wsl-bridge-offline-refusal-text'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '#shared/agent-session/failures/agent-session-failure-copy'
import {
  AGENT_SESSION_START_NOTICE_COPY as NOTICE,
  type AgentSessionStartNoticeCopyId,
  type AgentSessionStartNoticeSay
} from '#shared/agent-session/failures/agent-session-start-notice-words'

export const START_FAILURE_PIECES = {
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
  startProgramMissing: () =>
    translate('components.native-chat.failureWords.startProgramMissing', COPY.startProgramMissing),
  startProgramMissingStep: (values) =>
    translate(
      'components.native-chat.failureWords.startProgramMissingStep',
      COPY.startProgramMissingStep,
      values
    ),
  startNotAllowed: () =>
    translate('components.native-chat.failureWords.startNotAllowed', COPY.startNotAllowed),
  startNotAllowedStep: () =>
    translate('components.native-chat.failureWords.startNotAllowedStep', COPY.startNotAllowedStep),
  startStorageFull: () =>
    translate('components.native-chat.failureWords.startStorageFull', COPY.startStorageFull),
  startStorageFullStep: () =>
    translate(
      'components.native-chat.failureWords.startStorageFullStep',
      COPY.startStorageFullStep
    ),
  startFolderNotPrivate: (values) =>
    translate(
      'components.native-chat.failureWords.startFolderNotPrivate',
      COPY.startFolderNotPrivate,
      values
    ),
  startFolderNotPrivateStep: () =>
    translate(
      'components.native-chat.failureWords.startFolderNotPrivateStep',
      COPY.startFolderNotPrivateStep
    ),
  startNoAnswer: () =>
    translate('components.native-chat.failureWords.startNoAnswer', COPY.startNoAnswer),
  startNoAnswerStep: () =>
    translate('components.native-chat.failureWords.startNoAnswerStep', COPY.startNoAnswerStep),
  startNoAnswerHint: () =>
    translate('components.native-chat.failureWords.startNoAnswerHint', COPY.startNoAnswerHint),
  startServiceRestarted: () =>
    translate(
      'components.native-chat.failureWords.startServiceRestarted',
      COPY.startServiceRestarted
    ),
  startModelProviderMissing: (values) =>
    translate(
      'components.native-chat.failureWords.startModelProviderMissing',
      COPY.startModelProviderMissing,
      values
    ),
  startServerLog: () =>
    translate('components.native-chat.failureWords.startServerLog', COPY.startServerLog),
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

const START_NOTICE_PIECES: Record<
  AgentSessionStartNoticeCopyId,
  (values: { agent?: string; host?: string; status?: string }) => string
> = {
  notSent: () => translate('components.native-chat.startNotice.notSent', NOTICE.notSent),
  sendItAgain: () =>
    translate('components.native-chat.startNotice.sendItAgain', NOTICE.sendItAgain),
  tookTooLong: () =>
    translate('components.native-chat.startNotice.tookTooLong', NOTICE.tookTooLong),
  tookTooLongNotSent: () =>
    translate('components.native-chat.startNotice.tookTooLongNotSent', NOTICE.tookTooLongNotSent),
  mayStillBeClosing: (values) =>
    translate(
      'components.native-chat.startNotice.mayStillBeClosing',
      NOTICE.mayStillBeClosing,
      values
    ),
  closeOtherCodexChats: () =>
    translate(
      'components.native-chat.startNotice.closeOtherCodexChats',
      NOTICE.closeOtherCodexChats
    ),
  programMissing: (values) =>
    translate('components.native-chat.startNotice.programMissing', NOTICE.programMissing, values),
  notAllowed: (values) =>
    translate('components.native-chat.startNotice.notAllowed', NOTICE.notAllowed, values),
  storageFull: (values) =>
    translate('components.native-chat.startNotice.storageFull', NOTICE.storageFull, values),
  folderNotPrivate: (values) =>
    translate(
      'components.native-chat.startNotice.folderNotPrivate',
      NOTICE.folderNotPrivate,
      values
    ),
  exitedWhileStarting: (values) =>
    translate(
      'components.native-chat.startNotice.exitedWhileStarting',
      NOTICE.exitedWhileStarting,
      values
    ),
  keepFolderPrivate: () =>
    translate('components.native-chat.startNotice.keepFolderPrivate', NOTICE.keepFolderPrivate),
  heldByOrcaServer: () =>
    translate('components.native-chat.startNotice.heldByOrcaServer', NOTICE.heldByOrcaServer),
  couldNotContinue: (values) =>
    translate(
      'components.native-chat.startNotice.couldNotContinue',
      NOTICE.couldNotContinue,
      values
    )
}

export const sayAgentSessionStartNoticeTranslated: AgentSessionStartNoticeSay = (id, values = {}) =>
  START_NOTICE_PIECES[id](values)
