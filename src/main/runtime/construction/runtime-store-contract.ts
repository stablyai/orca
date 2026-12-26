import type { ClientReadableSettings } from '../client/settings/client-readable-settings'
import type { Store } from '../../persistence/loading-store/store'
import type { StoreParts } from '../../persistence/loading-store/store-parts'
import type { NativeChatPromptSuggestionSettingsSlice } from '../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { VoiceSettings } from '../../../shared/speech/speech-types'

type StorePart<Name extends keyof StoreParts> = Partial<
  Pick<StoreParts[Name], keyof StoreParts[Name]>
>

export type RuntimeStoreParts = {
  sessionSnapshots?: StorePart<'sessionSnapshots'>
  ptyBindings?: StorePart<'ptyBindings'>
  remoteLayoutSnapshots?: StorePart<'remoteLayoutSnapshots'>
  sessions?: StorePart<'sessions'>
  orcadCatalogImports?: StorePart<'orcadCatalogImports'>
  orcadBlobInstalls?: StorePart<'orcadBlobInstalls'>
  orcadStayedTabs?: StorePart<'orcadStayedTabs'>
  layoutCommands?: StorePart<'layoutCommands'>
  sparsePresets?: StorePart<'sparsePresets'>
  bots?: StorePart<'bots'>
  metadata?: StorePart<'metadata'>
  projects?: StorePart<'projects'>
  mobileTabSelections?: StorePart<'mobileTabSelections'>
}

export type RuntimeStore = {
  parts?: RuntimeStoreParts
  getRepos: Store['getRepos']
  getSshTargets?: Store['getSshTargets']
  getSshTarget?: Store['getSshTarget']
  getRepo: Store['getRepo']
  getRepoForHost?: Store['getRepoForHost']
  getRepoRegistrations?: Store['getRepoRegistrations']
  addRepo: Store['addRepo']
  updateRepo: Store['updateRepo']
  addRetiredWorktreeName: Store['addRetiredWorktreeName']
  mergeRetiredWorktreeNames?: Store['mergeRetiredWorktreeNames']
  getRetiredWorktreeNameRegistry?: Store['getRetiredWorktreeNameRegistry']
  getRetiredWorktreeNameRegistryForNamespace?: Store['getRetiredWorktreeNameRegistryForNamespace']
  getProjects: Store['getProjects']
  updateProject: Store['updateProject']
  getProjectHostSetups: Store['getProjectHostSetups']
  createProjectHostSetup: Store['createProjectHostSetup']
  updateProjectHostSetup: Store['updateProjectHostSetup']
  deleteProjectHostSetup: Store['deleteProjectHostSetup']
  getProjectGroups: Store['getProjectGroups']
  createProjectGroup: Store['createProjectGroup']
  updateProjectGroup: Store['updateProjectGroup']
  updateProjectGroups: Store['updateProjectGroups']
  setProjectGroupParents: Store['setProjectGroupParents']
  deleteProjectGroup: Store['deleteProjectGroup']
  moveProjectToGroup: Store['moveProjectToGroup']
  getProjectGroup: Store['getProjectGroup']
  getFolderWorkspace?: Store['getFolderWorkspace']
  getFolderWorkspaces?: Store['getFolderWorkspaces']
  createFolderWorkspace?: Store['createFolderWorkspace']
  updateFolderWorkspace?: Store['updateFolderWorkspace']
  removeFolderWorkspace?: Store['removeFolderWorkspace']
  removeProjectForHost?: Store['removeProjectForHost']
  reorderRepos?: Store['reorderRepos']
  getAllWorktreeMeta: Store['getAllWorktreeMeta']
  getWorkspaceMetadataCursor?: Store['getWorkspaceMetadataCursor']
  getAllWorktreeMetaForHost?: Store['getAllWorktreeMetaForHost']
  listAllWorktreeMetaEntries?: Store['listAllWorktreeMetaEntries']
  captureNativeLocalWorktreeMetadataScanExpectation?: Store['captureNativeLocalWorktreeMetadataScanExpectation']
  pruneSessionlessMissingLocalWorktreeMetadataForRepo?: Store['pruneSessionlessMissingLocalWorktreeMetadataForRepo']
  getProfileStorageDirectory?: Store['getProfileStorageDirectory']
  getWorktreeMeta: Store['getWorktreeMeta']
  setWorktreeMeta: Store['setWorktreeMeta']
  setWorktreeMetaBatch: Store['setWorktreeMetaBatch']
  getWorktreeMetaForHost?: Store['getWorktreeMetaForHost']
  peekWorktreeMetaForHost?: Store['peekWorktreeMetaForHost']
  removeWorktreeMeta: Store['removeWorktreeMeta']
  removeUnhostedWorktreeMeta?: Store['removeUnhostedWorktreeMeta']
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
  getWorktreeLineage?: Store['getWorktreeLineage']
  getAllWorktreeLineage?: Store['getAllWorktreeLineage']
  setWorktreeLineage?: Store['setWorktreeLineage']
  removeWorktreeLineage?: Store['removeWorktreeLineage']
  getWorkspaceLineage?: Store['getWorkspaceLineage']
  getAllWorkspaceLineage?: Store['getAllWorkspaceLineage']
  setWorkspaceLineage?: Store['setWorkspaceLineage']
  removeWorkspaceLineage?: Store['removeWorkspaceLineage']
  setFolderParentLineage?: Store['setFolderParentLineage']
  getCrossStoreWorkspaceLineage?: Store['getCrossStoreWorkspaceLineage']
  getAllCrossStoreWorkspaceLineage?: Store['getAllCrossStoreWorkspaceLineage']
  setCrossStoreWorkspaceLineage?: Store['setCrossStoreWorkspaceLineage']
  removeCrossStoreWorkspaceLineage?: Store['removeCrossStoreWorkspaceLineage']
  getGitHubCache: Store['getGitHubCache']
  setGitHubCache?: Store['setGitHubCache']
  onGitHubCacheWritten?: Store['onGitHubCacheWritten']
  getWorkspaceSession?: Store['getWorkspaceSession']
  getWorkspaceSessionHostIds?: Store['getWorkspaceSessionHostIds']
  getAllWorkspaceSessionPartitionIds?: Store['getAllWorkspaceSessionPartitionIds']
  onWorkspaceSessionWritten?: Store['onWorkspaceSessionWritten']
  onWorkspaceSessionOperationEnded?: Store['onWorkspaceSessionOperationEnded']
  onStateWritten?: Store['onStateWritten']
  onWorktreeMetaWritten?: Store['onWorktreeMetaWritten']
  runDurableMutation?: Store['runDurableMutation']
  flushOrThrow?: Store['flushOrThrow']
  flushPendingOrThrowAsync?: Store['flushPendingOrThrowAsync']
  getPtyBindingGeneration?: Store['getPtyBindingGeneration']
  getPtyBindingGenerations?: Store['getPtyBindingGenerations']
  getPtyBindingGenerationVersion?: Store['getPtyBindingGenerationVersion']
  getHeldLayouts?: Store['getHeldLayouts']
  applyLayoutCommand?: Store['applyLayoutCommand']
  getSshRemotePtyLeases?: Store['getSshRemotePtyLeases']
  getUI?: Store['getUI']
  getActivityMarkRecords?: Store['getActivityMarkRecords']
  onUIChanged?: Store['onUIChanged']
  updateUI?: Store['updateUI']
  recordFeatureInteraction?: Store['recordFeatureInteraction']
  listAutomations?: Store['listAutomations']
  listAutomationsForScope?: Store['listAutomationsForScope']
  assertAutomationOwnerFence?: Store['assertAutomationOwnerFence']
  automationOwnerPrecondition?: Store['automationOwnerPrecondition']
  automationChangeSelector?: Store['automationChangeSelector']
  getAutomationRunsSnapshot?: Store['getAutomationRunsSnapshot']
  listAutomationRuns?: Store['listAutomationRuns']
  isAutomationStorageUnverified?: Store['isAutomationStorageUnverified']
  listAutomationRunsByAutomation?: Store['listAutomationRunsByAutomation']
  listAutomationRunsPage?: Store['listAutomationRunsPage']
  createAutomation?: Store['createAutomation']
  updateAutomation?: Store['updateAutomation']
  updateAutomations?: Store['updateAutomations']
  deleteAutomation?: Store['deleteAutomation']
  getBots?: Store['getBots']
  getBotsIncludingPending?: Store['getBotsIncludingPending']
  saveBot?: Store['saveBot']
  removeBot?: Store['removeBot']
  saveBotOfferDraft?: Store['saveBotOfferDraft']
  getSettings(): Partial<Pick<GlobalSettings, 'uiLanguage'>> & {
    agentCliUpdateMode?: GlobalSettings['agentCliUpdateMode']
    checkAgentCliUpdates?: boolean
    agentCliAutoUpdateDefault?: GlobalSettings['agentCliAutoUpdateDefault']
    telemetry?: GlobalSettings['telemetry']
    browserClientHostedRemoteEnabled?: GlobalSettings['browserClientHostedRemoteEnabled']
    autoRenameBranchFromWork?: GlobalSettings['autoRenameBranchFromWork']
    nativeChatAutoName?: GlobalSettings['nativeChatAutoName']
    antigravityChatNaming?: GlobalSettings['antigravityChatNaming']
    nativeChatResumeWorkOnRestart?: GlobalSettings['nativeChatResumeWorkOnRestart']
    notifications?: GlobalSettings['notifications']
    claudeManagedAccounts?: GlobalSettings['claudeManagedAccounts']
    claudeOAuthUsageEnabled?: GlobalSettings['claudeOAuthUsageEnabled']
    httpProxyUrl?: GlobalSettings['httpProxyUrl']
    httpProxyBypassRules?: GlobalSettings['httpProxyBypassRules']
    activeClaudeManagedAccountId?: GlobalSettings['activeClaudeManagedAccountId']
    activeClaudeManagedAccountIdsByRuntime?: GlobalSettings['activeClaudeManagedAccountIdsByRuntime']
    activeCodexManagedAccountId?: GlobalSettings['activeCodexManagedAccountId']
    activeCodexManagedAccountIdsByRuntime?: GlobalSettings['activeCodexManagedAccountIdsByRuntime']
    agentWorkspaceTrustEnabled?: GlobalSettings['agentWorkspaceTrustEnabled']
    codexManagedAccounts?: GlobalSettings['codexManagedAccounts']
    codexShareHistoryAcrossAccounts?: GlobalSettings['codexShareHistoryAcrossAccounts']
    providerAccountOrder?: GlobalSettings['providerAccountOrder']
    automaticAccountSwitching?: GlobalSettings['automaticAccountSwitching']
    pausedAccounts?: GlobalSettings['pausedAccounts']
    automaticAccountSwitchHistory?: GlobalSettings['automaticAccountSwitchHistory']
    automaticAccountSwitchFloors?: GlobalSettings['automaticAccountSwitchFloors']
    managedAccountDisplayNames?: GlobalSettings['managedAccountDisplayNames']
    codexSessionSourceHome?: GlobalSettings['codexSessionSourceHome']
    deleteChatHistoryWithWorkspace?: GlobalSettings['deleteChatHistoryWithWorkspace']
    deleteOrcaChatsWithWorkspace?: GlobalSettings['deleteOrcaChatsWithWorkspace']
    deleteAgentTranscriptsWithWorkspace?: GlobalSettings['deleteAgentTranscriptsWithWorkspace']
    nestedWorkerMaxDepth?: GlobalSettings['nestedWorkerMaxDepth']
    orchestrationWorkerAutoReleaseEnabled?: GlobalSettings['orchestrationWorkerAutoReleaseEnabled']
    orchestrationCoordinatorApprovalsEnabled?: GlobalSettings['orchestrationCoordinatorApprovalsEnabled']
    workspaceDir: string
    nestWorkspaces: boolean
    workspaceDirHistory?: GlobalSettings['workspaceDirHistory']
    // Read by worktree placement: decides whether this project's worktrees
    // mirror into a WSL distro instead of the Windows drive.
    localWindowsRuntimeDefault?: GlobalSettings['localWindowsRuntimeDefault']
    // WSL-host-only explanations and routing need the setting on (the default).
    experimentalWslHosts?: GlobalSettings['experimentalWslHosts']
    refreshLocalBaseRefOnWorktreeCreate: boolean
    localBaseRefSuggestionDismissed?: boolean
    branchPrefix: string
    branchPrefixCustom: string
    defaultTuiAgent?: GlobalSettings['defaultTuiAgent']
    defaultWorktreeHostId?: GlobalSettings['defaultWorktreeHostId']
    newWorkspaceSetupOnly?: GlobalSettings['newWorkspaceSetupOnly']
    disabledTuiAgents?: GlobalSettings['disabledTuiAgents']
    agentCmdOverrides?: GlobalSettings['agentCmdOverrides']
    agentLaunchChoices?: GlobalSettings['agentLaunchChoices']
    agentDefaultArgs?: GlobalSettings['agentDefaultArgs']
    agentDefaultEnv?: GlobalSettings['agentDefaultEnv']
    agentPermissionDefault?: GlobalSettings['agentPermissionDefault']
    agentPermissionOverrides?: GlobalSettings['agentPermissionOverrides']
    terminalWindowsShell?: GlobalSettings['terminalWindowsShell']
    // Read by the launch-line carry rule to name the shell a local line is typed into.
    terminalDefaultShell?: GlobalSettings['terminalDefaultShell']
    floatingTerminalEnabled?: GlobalSettings['floatingTerminalEnabled']
    floatingTerminalCwd?: GlobalSettings['floatingTerminalCwd']
    floatingTerminalTrustedCwds?: GlobalSettings['floatingTerminalTrustedCwds']
    agentHookAdmission?: GlobalSettings['agentHookAdmission']
    followSymlinkedDirectories?: GlobalSettings['followSymlinkedDirectories']
    tabAutoGenerateTitle?: GlobalSettings['tabAutoGenerateTitle']
    terminalScopeHistoryByWorktree?: GlobalSettings['terminalScopeHistoryByWorktree']
    theme?: GlobalSettings['theme']
    terminalThemeDark?: GlobalSettings['terminalThemeDark']
    terminalThemeLight?: GlobalSettings['terminalThemeLight']
    terminalUseSeparateLightTheme?: GlobalSettings['terminalUseSeparateLightTheme']
    agentDefaultSurface?: GlobalSettings['agentDefaultSurface']
    agentDefaultSurfaceChosen?: GlobalSettings['agentDefaultSurfaceChosen']
    nativeChatProviders?: GlobalSettings['nativeChatProviders']
    antigravityChatAuth?: GlobalSettings['antigravityChatAuth']
    antigravityServerAutoUpdateEnabled?: GlobalSettings['antigravityServerAutoUpdateEnabled']
    antigravityGoogleSignIn?: GlobalSettings['antigravityGoogleSignIn']
    botsEnabled?: GlobalSettings['botsEnabled']
    artifactSharingEnabled?: GlobalSettings['artifactSharingEnabled']
    terminalQuickCommands?: GlobalSettings['terminalQuickCommands']
    gitlabProjects?: GlobalSettings['gitlabProjects']
    mobileAutoRestoreFitMs?: number | null
    mobileEmulatorEnabled?: boolean
    mobileEmulatorDefaultDeviceUdid?: string | null
    machineName?: GlobalSettings['machineName']
    voice?: VoiceSettings
    claudeAgentTeamsMode?: GlobalSettings['claudeAgentTeamsMode']
    claudeAccountSwitchRunningSessions?: GlobalSettings['claudeAccountSwitchRunningSessions']
    antigravityAccountSwitchRunningSessions?: GlobalSettings['antigravityAccountSwitchRunningSessions']
    // Read query-responder kill switches per ingested chunk to capture reply ownership.
    terminalMainSideEffectAuthority?: GlobalSettings['terminalMainSideEffectAuthority']
    terminalHiddenDeliveryGate?: GlobalSettings['terminalHiddenDeliveryGate']
    terminalModelQueryAuthority?: GlobalSettings['terminalModelQueryAuthority']
    worktreeVisibilityDefaults?: GlobalSettings['worktreeVisibilityDefaults']
    allowedUncHosts?: GlobalSettings['allowedUncHosts']
    workspaceCleanupPolicy?: GlobalSettings['workspaceCleanupPolicy']
    hostSettingOverrides?: GlobalSettings['hostSettingOverrides']
    activeRuntimeEnvironmentId?: GlobalSettings['activeRuntimeEnvironmentId']
    agentSkillSharingEnabled?: GlobalSettings['agentSkillSharingEnabled']
    nativeChatSessionOptions?: GlobalSettings['nativeChatSessionOptions']
    nativeChatPermissionMode?: GlobalSettings['nativeChatPermissionMode']
    nativeChatQueueFollowUps?: GlobalSettings['nativeChatQueueFollowUps']
    botFollowUps?: GlobalSettings['botFollowUps']
    nativeChatAutoContinueAfterUsageLimit?: GlobalSettings['nativeChatAutoContinueAfterUsageLimit']
    nativeChatIdleStopMinutes?: GlobalSettings['nativeChatIdleStopMinutes']
    nativeChatIdleCompaction?: GlobalSettings['nativeChatIdleCompaction']
    nativeChatBackgroundCompaction?: GlobalSettings['nativeChatBackgroundCompaction']
    nativeChatClaudeArtifactTool?: GlobalSettings['nativeChatClaudeArtifactTool']
    nativeChatInlineVisuals?: GlobalSettings['nativeChatInlineVisuals']
    experimentalSharedCodexServers?: GlobalSettings['experimentalSharedCodexServers']
    experimentalSharedCodexServersUserSet?: GlobalSettings['experimentalSharedCodexServersUserSet']
    experimentalSlackQuestionCards?: GlobalSettings['experimentalSlackQuestionCards']
    experimentalShallowCloneRepack?: GlobalSettings['experimentalShallowCloneRepack']
    experimentalPackIndexDuringMaintenance?: GlobalSettings['experimentalPackIndexDuringMaintenance']
    nativeChatInheritShellEnvironment?: GlobalSettings['nativeChatInheritShellEnvironment']
    nativeChatShellEnvironmentVariables?: GlobalSettings['nativeChatShellEnvironmentVariables']
    aiVaultSearch?: GlobalSettings['aiVaultSearch']
    sourceControlAi?: GlobalSettings['sourceControlAi']
    commitMessageAi?: GlobalSettings['commitMessageAi']
  } & NativeChatPromptSuggestionSettingsSlice &
    Partial<ClientReadableSettings> &
    Pick<GlobalSettings, 'nativeChatCiResultLines'>
  updateSettings?: (
    updates: Partial<GlobalSettings>,
    options?: { notifyListeners?: boolean; originWebContentsId?: number }
  ) => unknown
  updateSettingsAndFlush?: Store['updateSettingsAndFlush']
  isWritesFrozen?: Store['isWritesFrozen']
  onSettingsChanged?: Store['onSettingsChanged']
}
