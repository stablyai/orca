// Translate shared failure sentence pieces whole with shared English fallbacks to keep host and desktop wording aligned.

import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues,
  type AgentSessionFailureSay
} from '#shared/agent-session/failures/agent-session-failure-copy'
import { AVAILABILITY_PIECES } from './agent-session-availability-words-text'
import { ATTACHMENT_FAILURE_PIECES } from './agent-session-failure-attachment-words-text'
import { STOP_FAILURE_PIECES } from './agent-session-failure-stop-words-text'
import { HOST_STOP_PIECES } from './agent-session-host-stop-words-text'
import { PROVIDER_EXIT_PIECES } from './agent-session-provider-exit-words-text'
import { PROVIDER_RETRY_PIECES } from './agent-session-provider-retry-words-text'
import { USAGE_LIMIT_PIECES } from './agent-session-usage-limit-words-text'
import { PROVIDER_FAILURE_PIECES } from './agent-session-provider-failure-words-text'
import { START_FAILURE_PIECES } from './agent-session-start-failure-words-text'

// The pieces a refusal notice says too keep the notice's keys, so each has one translation.
const PIECES: Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string> =
  {
    theAgent: () => translate('components.native-chat.failureWords.theAgent', COPY.theAgent),
    pluginInputRequired: (values) =>
      translate(
        'components.native-chat.failureWords.pluginInputRequired',
        COPY.pluginInputRequired,
        values
      ),
    ...START_FAILURE_PIECES,
    runCommandAgain: (values) =>
      translate(
        'components.native-chat.failureWords.runCommandAgain',
        COPY.runCommandAgain,
        values
      ),
    sendToTryAgain: () =>
      translate('components.native-chat.failureWords.sendToTryAgain', COPY.sendToTryAgain),
    sendAgainToTryOnceMore: () =>
      translate(
        'components.native-chat.failureWords.sendAgainToTryOnceMore',
        COPY.sendAgainToTryOnceMore
      ),
    argumentsUnsupportedOption: (values) =>
      translate(
        'components.native-chat.failureWords.argumentsUnsupportedOption',
        COPY.argumentsUnsupportedOption,
        values
      ),
    argumentsMissingValue: (values) =>
      translate(
        'components.native-chat.failureWords.argumentsMissingValue',
        COPY.argumentsMissingValue,
        values
      ),
    argumentsMultipleValues: (values) =>
      translate(
        'components.native-chat.failureWords.argumentsMultipleValues',
        COPY.argumentsMultipleValues,
        values
      ),
    argumentsPositionalPrompt: () =>
      translate(
        'components.native-chat.failureWords.argumentsPositionalPrompt',
        COPY.argumentsPositionalPrompt
      ),
    editSavedArguments: () =>
      translate('components.native-chat.failureWords.editSavedArguments', COPY.editSavedArguments),
    terminalAgentHoldsChat: () =>
      translate(
        'components.native-chat.writeNotice.terminalAgentHoldsChat',
        COPY.terminalAgentHoldsChat
      ),
    quitTerminalAgent: () =>
      translate('components.native-chat.writeNotice.quitTerminalAgent', COPY.quitTerminalAgent),
    startNewChat: () =>
      translate('components.native-chat.writeNotice.startNewChat', COPY.startNewChat),
    notSignedIn: (values) =>
      translate('components.native-chat.failureWords.notSignedIn', COPY.notSignedIn, values),
    antigravityAuthUnreachable: () =>
      translate(
        'components.native-chat.failureWords.antigravityAuthUnreachable',
        COPY.antigravityAuthUnreachable
      ),
    ...AVAILABILITY_PIECES,
    signInFirst: () =>
      translate('components.native-chat.failureWords.signInFirst', COPY.signInFirst),
    signInThenRunCommand: (values) =>
      translate(
        'components.native-chat.failureWords.signInThenRunCommand',
        COPY.signInThenRunCommand,
        values
      ),
    signInThenSend: () =>
      translate('components.native-chat.failureWords.signInThenSend', COPY.signInThenSend),
    historyTooLarge: () =>
      translate('components.native-chat.failureWords.historyTooLarge', COPY.historyTooLarge),
    managedAccountEnvOverride: () =>
      translate(
        'components.native-chat.failureWords.managedAccountEnvOverride',
        COPY.managedAccountEnvOverride
      ),
    accountSwitchInProgress: (values) =>
      translate(
        'components.native-chat.failureWords.accountSwitchInProgress',
        COPY.accountSwitchInProgress,
        values
      ),
    managedAccountUnsupported: () =>
      translate(
        'components.native-chat.failureWords.managedAccountUnsupported',
        COPY.managedAccountUnsupported
      ),
    launchFolderMissing: () =>
      translate(
        'components.native-chat.failureWords.launchFolderMissing',
        COPY.launchFolderMissing
      ),
    historyInOtherAccount: () =>
      translate(
        'components.native-chat.failureWords.historyInOtherAccount',
        COPY.historyInOtherAccount
      ),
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
    codexSystemHomeMissing: () =>
      translate(
        'components.native-chat.failureWords.codexSystemHomeMissing',
        COPY.codexSystemHomeMissing
      ),
    agentCommandNotRunnable: (values) =>
      translate(
        'components.native-chat.failureWords.agentCommandNotRunnable',
        COPY.agentCommandNotRunnable,
        values
      ),
    agentCommandNotPlain: (values) =>
      translate(
        'components.native-chat.failureWords.agentCommandNotPlain',
        COPY.agentCommandNotPlain,
        values
      ),
    agentCommandFailed: (values) =>
      translate(
        'components.native-chat.failureWords.agentCommandFailed',
        COPY.agentCommandFailed,
        values
      ),
    runtimeNotInstalled: (values) =>
      translate(
        'components.native-chat.failureWords.runtimeNotInstalled',
        COPY.runtimeNotInstalled,
        values
      ),
    fullAccessAsRoot: (values) =>
      translate(
        'components.native-chat.failureWords.fullAccessAsRoot',
        COPY.fullAccessAsRoot,
        values
      ),
    launchPreparationFailed: (values) =>
      translate(
        'components.native-chat.failureWords.launchPreparationFailed',
        COPY.launchPreparationFailed,
        values
      ),
    conversationOpenElsewhere: () =>
      translate(
        'components.native-chat.failureWords.conversationOpenElsewhere',
        'This chat is open in another app, terminal or chat. Close it there and try again.'
      ),
    conversationOpenInTerminal: (values) =>
      translate(
        'components.native-chat.failureWords.conversationOpenInTerminal',
        COPY.conversationOpenInTerminal,
        values
      ),
    chooseClaudeAccount: () =>
      translate(
        'components.native-chat.failureWords.chooseClaudeAccount',
        COPY.chooseClaudeAccount
      ),
    chooseClaudeAccountThenRunCommand: (values) =>
      translate(
        'components.native-chat.failureWords.chooseClaudeAccountThenRunCommand',
        COPY.chooseClaudeAccountThenRunCommand,
        values
      ),
    chooseClaudeAccountThenSend: () =>
      translate(
        'components.native-chat.failureWords.chooseClaudeAccountThenSend',
        COPY.chooseClaudeAccountThenSend
      ),
    ...PROVIDER_EXIT_PIECES,
    claudeEffortInvalid: () =>
      translate(
        'components.native-chat.failureWords.claudeEffortInvalid',
        COPY.claudeEffortInvalid
      ),
    ...PROVIDER_FAILURE_PIECES,
    providerRejected: (values) =>
      translate(
        'components.native-chat.failureWords.providerRejected',
        COPY.providerRejected,
        values
      ),
    providerRejectedQuoted: (values) =>
      translate(
        'components.native-chat.failureWords.providerRejectedQuoted',
        COPY.providerRejectedQuoted,
        values
      ),
    ...ATTACHMENT_FAILURE_PIECES,
    emptyMessage: () =>
      translate('components.native-chat.failureWords.emptyMessage', COPY.emptyMessage),
    commandUnavailable: (values) =>
      translate(
        'components.native-chat.failureWords.commandUnavailable',
        COPY.commandUnavailable,
        values
      ),
    queueFull: () => translate('components.native-chat.failureWords.queueFull', COPY.queueFull),
    writeFailed: () =>
      translate('components.native-chat.failureWords.writeFailed', COPY.writeFailed),
    cancelled: () => translate('components.native-chat.failureWords.cancelled', COPY.cancelled),
    chatClosed: () => translate('components.native-chat.failureWords.chatClosed', COPY.chatClosed),
    hostRestarted: () =>
      translate(
        'components.native-chat.failureWords.hostRestarted',
        'The app restarted before this message was sent.'
      ),
    notDelivered: () =>
      translate('components.native-chat.failureWords.notDelivered', COPY.notDelivered),
    notDeliveredSendAgain: () =>
      translate(
        'components.native-chat.failureWords.notDeliveredSendAgain',
        COPY.notDeliveredSendAgain
      ),
    commandRefused: () =>
      translate('components.native-chat.failureWords.commandRefused', COPY.commandRefused),
    commandRefusedTryAgain: () =>
      translate(
        'components.native-chat.failureWords.commandRefusedTryAgain',
        COPY.commandRefusedTryAgain
      ),
    backgroundTasksRunning: () =>
      translate(
        'components.native-chat.writeNotice.backgroundTasksRunning',
        COPY.backgroundTasksRunning
      ),
    waitForBackgroundTasks: () =>
      translate(
        'components.native-chat.writeNotice.waitForBackgroundTasks',
        COPY.waitForBackgroundTasks
      ),
    agentStarting: () =>
      translate('components.native-chat.writeNotice.agentStarting', COPY.agentStarting),
    waitForStart: () =>
      translate('components.native-chat.writeNotice.waitForStart', COPY.waitForStart),
    agentStillWorking: () =>
      translate('components.native-chat.writeNotice.agentStillWorking', COPY.agentStillWorking),
    runCommandWhenDone: (values) =>
      translate(
        'components.native-chat.failureWords.runCommandWhenDone',
        COPY.runCommandWhenDone,
        values
      ),
    commandAfterAnswer: (values) =>
      translate(
        'components.native-chat.failureWords.commandAfterAnswer',
        COPY.commandAfterAnswer,
        values
      ),
    contextFull: () =>
      translate('components.native-chat.failureWords.contextFull', COPY.contextFull),
    contextFullNotFreed: () =>
      translate(
        'components.native-chat.failureWords.contextFullNotFreed',
        COPY.contextFullNotFreed
      ),
    compactionFailed: () =>
      translate('components.native-chat.failureWords.compactionFailed', COPY.compactionFailed),
    compactionFailedQuoted: (values) =>
      translate(
        'components.native-chat.failureWords.compactionFailedQuoted',
        COPY.compactionFailedQuoted,
        values
      ),
    compactionTooFewMessages: () =>
      translate(
        'components.native-chat.failureWords.compactionTooFewMessages',
        COPY.compactionTooFewMessages
      ),
    compactionNotEnoughFreed: () =>
      translate(
        'components.native-chat.failureWords.compactionNotEnoughFreed',
        COPY.compactionNotEnoughFreed
      ),
    compactionMediaTooLarge: () =>
      translate(
        'components.native-chat.failureWords.compactionMediaTooLarge',
        COPY.compactionMediaTooLarge
      ),
    compactionUnconfirmed: () =>
      translate(
        'components.native-chat.failureWords.compactionUnconfirmed',
        COPY.compactionUnconfirmed
      ),
    ...STOP_FAILURE_PIECES,
    answerUnconfirmed: () =>
      translate('components.native-chat.failureWords.answerUnconfirmed', COPY.answerUnconfirmed),
    promptAnswerInvalidDate: (values) =>
      translate(
        'components.native-chat.failureWords.promptAnswerInvalidDate',
        COPY.promptAnswerInvalidDate,
        values
      ),
    promptAnswerInvalidDateTime: (values) =>
      translate(
        'components.native-chat.failureWords.promptAnswerInvalidDateTime',
        COPY.promptAnswerInvalidDateTime,
        values
      ),
    promptAnswerInvalidValue: (values) =>
      translate(
        'components.native-chat.failureWords.promptAnswerInvalidValue',
        COPY.promptAnswerInvalidValue,
        values
      ),
    ...HOST_STOP_PIECES,
    ...PROVIDER_RETRY_PIECES,
    ...USAGE_LIMIT_PIECES,
    previousExitUnverifiable: (values) =>
      translate(
        'components.native-chat.failureWords.previousExitUnverifiable',
        COPY.previousExitUnverifiable,
        values
      )
  }

export const sayAgentSessionFailureTranslated: AgentSessionFailureSay = (id, values = {}) =>
  PIECES[id](values)
