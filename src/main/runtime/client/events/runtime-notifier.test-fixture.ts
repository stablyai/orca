import type { RuntimeNotifier } from './runtime-notifier-contract'

const quiet = (): void => {}

/** A window's notifier that hears everything and does nothing, but for what a test gives. */
export function quietRuntimeNotifier(given: Partial<RuntimeNotifier> = {}): RuntimeNotifier {
  return {
    agentHookNotice: quiet,
    automationsChanged: quiet,
    worktreesChanged: quiet,
    workspaceMetadataSet: quiet,
    worktreeBaseStatus: quiet,
    worktreeRemoteBranchConflict: quiet,
    reposChanged: quiet,
    browserProfilesChanged: quiet,
    botsChanged: quiet,
    orchestrationSessionWorkersChanged: quiet,
    peerMailReturned: quiet,
    mcpServersChanged: quiet,
    workspaceCleanupRunFinished: quiet,
    codexHistorySizeChanged: quiet,
    activateWorktree: quiet,
    createTerminal: quiet,
    agentLaunchPaneVerdict: quiet,
    startupDraftNotPasted: quiet,
    restartOffersChanged: quiet,
    resolveLegacyWorkerTerminalRecovery: quiet,
    splitTerminal: quiet,
    terminalSplitEqualized: quiet,
    renameTerminal: quiet,
    focusTerminal: quiet,
    closeTerminal: quiet,
    workspaceSleepChanged: quiet,
    sleepingMailChanged: quiet,
    terminalFitOverrideChanged: quiet,
    terminalDriverChanged: quiet,
    nativeChatLaunchDraftResolved: quiet,
    browserDriverChanged: quiet,
    browserRemoteViewersChanged: quiet,
    clientHostedBrowserRowsChanged: quiet,
    agentHeldForUnsentText: quiet,
    accountSelectedElsewhere: quiet,
    ...given
  }
}
