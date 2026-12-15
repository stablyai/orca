import { AGENT_SESSION_FAILURE_COPY } from '../../../../../src/shared/agent-session/failures/agent-session-failure-copy'
import type {
  AgentSessionFailureCopyId,
  AgentSessionFailureCopyValues
} from '../../../../../src/shared/agent-session/failures/agent-session-failure-copy'
import type { Translate } from '../../../i18n/mobile-i18n'

export function startFailureCopy(t: Translate) {
  return {
    savedConversationMissing: (values) =>
      t(
        'session.failure.savedConversationMissing',
        AGENT_SESSION_FAILURE_COPY.savedConversationMissing,
        values
      ),
    theAgent: (values) =>
      t('session.failure.theAgent', AGENT_SESSION_FAILURE_COPY.theAgent, values),
    claudeBackgroundSessionOwned: () =>
      t(
        'session.failure.claudeBackgroundSessionOwned',
        AGENT_SESSION_FAILURE_COPY.claudeBackgroundSessionOwned
      ),
    providerStartFailed: (values) =>
      t(
        'session.failure.providerStartFailed',
        AGENT_SESSION_FAILURE_COPY.providerStartFailed,
        values
      ),
    runCommandAgain: (values) =>
      t('session.failure.runCommandAgain', AGENT_SESSION_FAILURE_COPY.runCommandAgain, values),
    sendToTryAgain: (values) =>
      t('session.failure.sendToTryAgain', AGENT_SESSION_FAILURE_COPY.sendToTryAgain, values),
    sendAgainToTryOnceMore: (values) =>
      t(
        'session.failure.sendAgainToTryOnceMore',
        AGENT_SESSION_FAILURE_COPY.sendAgainToTryOnceMore,
        values
      ),
    couldNotStart: (values) =>
      t('session.failure.couldNotStart', AGENT_SESSION_FAILURE_COPY.couldNotStart, values),
    couldNotRestart: (values) =>
      t('session.failure.couldNotRestart', AGENT_SESSION_FAILURE_COPY.couldNotRestart, values),
    cliTooOld: (values) =>
      t(
        'session.failure.cliTooOld',
        '{{agent}} {{installedVersion}} is too old for chats. Update to {{minimumVersion}} or newer.',
        values
      ),
    startTimedOut: (values) =>
      t('session.failure.startTimedOut', AGENT_SESSION_FAILURE_COPY.startTimedOut, values),
    startTimedOutKeepsHappening: (values) =>
      t(
        'session.failure.startTimedOutKeepsHappening',
        AGENT_SESSION_FAILURE_COPY.startTimedOutKeepsHappening,
        values
      ),
    argumentsUnsupportedOption: (values) =>
      t(
        'session.failure.argumentsUnsupportedOption',
        AGENT_SESSION_FAILURE_COPY.argumentsUnsupportedOption,
        values
      ),
    argumentsMissingValue: (values) =>
      t(
        'session.failure.argumentsMissingValue',
        AGENT_SESSION_FAILURE_COPY.argumentsMissingValue,
        values
      ),
    argumentsMultipleValues: (values) =>
      t(
        'session.failure.argumentsMultipleValues',
        AGENT_SESSION_FAILURE_COPY.argumentsMultipleValues,
        values
      ),
    argumentsPositionalPrompt: (values) =>
      t(
        'session.failure.argumentsPositionalPrompt',
        AGENT_SESSION_FAILURE_COPY.argumentsPositionalPrompt,
        values
      ),
    editSavedArguments: (values) =>
      t(
        'session.failure.editSavedArguments',
        AGENT_SESSION_FAILURE_COPY.editSavedArguments,
        values
      ),
    terminalAgentHoldsChat: (values) =>
      t(
        'session.failure.terminalAgentHoldsChat',
        'This chat is still open in a terminal agent.',
        values
      ),
    quitTerminalAgent: (values) =>
      t('session.failure.quitTerminalAgent', 'Quit that agent to continue the chat here.', values),
    startNewChat: (values) =>
      t('session.failure.startNewChat', 'Start a new chat to continue.', values),
    notSignedIn: (values) =>
      t('session.failure.notSignedIn', AGENT_SESSION_FAILURE_COPY.notSignedIn, values),
    claudeSystemNotSignedIn: (values) =>
      t(
        'session.failure.claudeSystemNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.claudeSystemNotSignedIn,
        values
      ),
    claudeManagedNotSignedIn: (values) =>
      t(
        'session.failure.claudeManagedNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.claudeManagedNotSignedIn,
        values
      ),
    codexSystemNotSignedIn: (values) =>
      t(
        'session.failure.codexSystemNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.codexSystemNotSignedIn,
        values
      ),
    codexManagedNotSignedIn: (values) =>
      t(
        'session.failure.codexManagedNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.codexManagedNotSignedIn,
        values
      ),
    antigravityNotSignedIn: (values) =>
      t(
        'session.failure.antigravityNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.antigravityNotSignedIn,
        values
      ),
    antigravitySystemNotSignedIn: (values) =>
      t(
        'session.failure.antigravitySystemNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.antigravitySystemNotSignedIn,
        values
      ),
    agentCommandNotSignedIn: (values) =>
      t(
        'session.failure.agentCommandNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.agentCommandNotSignedIn,
        values
      ),
    interactiveAgentNotSignedIn: (values) =>
      t(
        'session.failure.interactiveAgentNotSignedIn',
        AGENT_SESSION_FAILURE_COPY.interactiveAgentNotSignedIn,
        values
      ),
    agentNotSignedIn: (values) =>
      t('session.failure.agentNotSignedIn', AGENT_SESSION_FAILURE_COPY.agentNotSignedIn, values),
    cliMissing: (values) =>
      t('session.failure.cliMissing', AGENT_SESSION_FAILURE_COPY.cliMissing, values),
    cliMissingInWslDistro: (values) =>
      t(
        'session.failure.cliMissingInWslDistro',
        AGENT_SESSION_FAILURE_COPY.cliMissingInWslDistro,
        values
      ),
    signInFirst: (values) =>
      t('session.failure.signInFirst', AGENT_SESSION_FAILURE_COPY.signInFirst, values),
    signInThenRunCommand: (values) =>
      t(
        'session.failure.signInThenRunCommand',
        AGENT_SESSION_FAILURE_COPY.signInThenRunCommand,
        values
      ),
    signInThenSend: (values) =>
      t('session.failure.signInThenSend', AGENT_SESSION_FAILURE_COPY.signInThenSend, values),
    thenSendAgain: (values) =>
      t('session.failure.thenSendAgain', AGENT_SESSION_FAILURE_COPY.thenSendAgain, values),
    historyTooLarge: (values) =>
      t('session.failure.historyTooLarge', AGENT_SESSION_FAILURE_COPY.historyTooLarge, values),
    managedAccountEnvOverride: (values) =>
      t(
        'session.failure.managedAccountEnvOverride',
        AGENT_SESSION_FAILURE_COPY.managedAccountEnvOverride,
        values
      ),
    accountSwitchInProgress: (values) =>
      t(
        'session.failure.accountSwitchInProgress',
        AGENT_SESSION_FAILURE_COPY.accountSwitchInProgress,
        values
      ),
    managedAccountUnsupported: (values) =>
      t(
        'session.failure.managedAccountUnsupported',
        AGENT_SESSION_FAILURE_COPY.managedAccountUnsupported,
        values
      ),
    launchFolderMissing: (values) =>
      t(
        'session.failure.launchFolderMissing',
        AGENT_SESSION_FAILURE_COPY.launchFolderMissing,
        values
      ),
    historyInOtherAccount: (values) =>
      t(
        'session.failure.historyInOtherAccount',
        AGENT_SESSION_FAILURE_COPY.historyInOtherAccount,
        values
      ),
    claudeAccountFolderMissing: (values) =>
      t(
        'session.failure.claudeAccountFolderMissing',
        "The selected Claude account's folder is missing. Sign in to it again or choose another account.",
        values
      ),
    claudeAccountSetupFailed: (values) =>
      t(
        'session.failure.claudeAccountSetupFailed',
        'The selected Claude account could not be set up. Try again or choose another account.',
        values
      ),
    codexSystemHomeMissing: () =>
      t(
        'session.failure.codexSystemHomeMissing',
        AGENT_SESSION_FAILURE_COPY.codexSystemHomeMissing
      ),
    agentCommandNotRunnable: (values) =>
      t(
        'session.failure.agentCommandNotRunnable',
        "{{agent}}'s Command in Settings → Agents must be a program path or name Orca can find, with no arguments or variables. Change it or reset it.",
        values
      ),
    agentCommandFailed: (values) =>
      t(
        'session.failure.agentCommandFailed',
        "{{agent}}'s Command in Settings → Agents didn't start {{agent}}: {{detail}}. Change it or reset it.",
        values
      ),
    runtimeNotInstalled: (values) =>
      t(
        'session.failure.runtimeNotInstalled',
        AGENT_SESSION_FAILURE_COPY.runtimeNotInstalled,
        values
      ),
    autoPermissionUnavailable: (values) =>
      t(
        'session.failure.autoPermissionUnavailable',
        AGENT_SESSION_FAILURE_COPY.autoPermissionUnavailable,
        values
      ),
    fullAccessAsRoot: (values) =>
      t('session.failure.fullAccessAsRoot', AGENT_SESSION_FAILURE_COPY.fullAccessAsRoot, values),
    botToolsNeedStatusHooks: (values) =>
      t(
        'session.failure.botToolsNeedStatusHooks',
        AGENT_SESSION_FAILURE_COPY.botToolsNeedStatusHooks,
        values
      ),
    botToolsGatewayOutdated: (values) =>
      t(
        'session.failure.botToolsGatewayOutdated',
        AGENT_SESSION_FAILURE_COPY.botToolsGatewayOutdated,
        values
      ),
    launchPreparationFailed: (values) =>
      t(
        'session.failure.launchPreparationFailed',
        AGENT_SESSION_FAILURE_COPY.launchPreparationFailed,
        values
      ),
    conversationOpenElsewhere: (values) =>
      t(
        'session.failure.conversationOpenElsewhere',
        AGENT_SESSION_FAILURE_COPY.conversationOpenElsewhere,
        values
      ),
    conversationOpenInTerminal: (values) =>
      t(
        'session.failure.conversationOpenInTerminal',
        AGENT_SESSION_FAILURE_COPY.conversationOpenInTerminal,
        values
      ),
    chooseClaudeAccount: (values) =>
      t(
        'session.failure.chooseClaudeAccount',
        AGENT_SESSION_FAILURE_COPY.chooseClaudeAccount,
        values
      ),
    chooseClaudeAccountThenRunCommand: (values) =>
      t(
        'session.failure.chooseClaudeAccountThenRunCommand',
        AGENT_SESSION_FAILURE_COPY.chooseClaudeAccountThenRunCommand,
        values
      ),
    chooseClaudeAccountThenSend: (values) =>
      t(
        'session.failure.chooseClaudeAccountThenSend',
        AGENT_SESSION_FAILURE_COPY.chooseClaudeAccountThenSend,
        values
      )
  } satisfies Partial<
    Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
  >
}
