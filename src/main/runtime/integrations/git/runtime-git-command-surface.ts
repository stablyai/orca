import type { RuntimeGitStatusCommands } from './runtime-git-status-commands'
import type { RuntimeGitDiffCommands } from './runtime-git-diff-commands'
import type { RuntimeGitSyncCommands } from './runtime-git-sync-commands'
import type { RuntimeGitGenerationCommands } from './runtime-git-generation-commands'
import type { RuntimeGitStagingCommands } from './runtime-git-staging-commands'
import type { RuntimeGitCommands } from './orca-runtime-git'

type RuntimeGitCommandName =
  | 'getRuntimeGitStatus'
  | 'getRuntimeGitSubmoduleStatus'
  | 'runRuntimeGitUserAct'
  | 'checkRuntimeGitIgnoredPaths'
  | 'getRuntimeGitRefs'
  | 'getRuntimeGitHistory'
  | 'getRuntimeGitConflictOperation'
  | 'getRuntimeGitMutationInFlight'
  | 'readRuntimeWorktreeAtRiskLocalFiles'
  | 'abortRuntimeGitMerge'
  | 'abortRuntimeGitRebase'
  | 'continueRuntimeGitRebase'
  | 'readRuntimeGitRebaseAutoStash'
  | 'switchRuntimeGitBranch'
  | 'checkoutRuntimeGitBranch'
  | 'listRuntimeGitLocalBranches'
  | 'getRuntimeGitDiff'
  | 'getRuntimeGitBranchCompare'
  | 'getRuntimeGitCommitCompare'
  | 'getRuntimeGitUpstreamStatus'
  | 'fetchRuntimeGit'
  | 'syncRuntimeGitForkDefaultBranch'
  | 'syncRuntimeLocalBaseBranch'
  | 'undoRuntimeLocalBaseBranchSync'
  | 'readRuntimeLocalBaseBranchSyncStatus'
  | 'retryRuntimeStaleBase'
  | 'pullRuntimeGit'
  | 'fastForwardRuntimeGit'
  | 'rebaseRuntimeGitFromBase'
  | 'pushRuntimeGit'
  | 'getRuntimeGitBranchDiff'
  | 'getRuntimeGitCommitDiff'
  | 'commitRuntimeGit'
  | 'createRuntimeGitBranch'
  | 'cherryPickRuntimeGit'
  | 'revertRuntimeGit'
  | 'sequencerAbortRuntimeGit'
  | 'sequencerContinueRuntimeGit'
  | 'completeRuntimeGitMerge'
  | 'generateRuntimeCommitMessage'
  | 'discoverRuntimeCommitMessageModels'
  | 'cancelRuntimeGenerateCommitMessage'
  | 'generateRuntimePullRequestFields'
  | 'cancelRuntimeGeneratePullRequestFields'
  | 'stageRuntimeGitPath'
  | 'resolveRuntimeGitConflict'
  | 'unstageRuntimeGitPath'
  | 'bulkStageRuntimeGitPaths'
  | 'bulkUnstageRuntimeGitPaths'
  | 'bulkDiscardRuntimeGitPaths'
  | 'discardRuntimeGitPath'
  | 'getRuntimeGitRemoteFileUrl'
  | 'getRuntimeGitRemoteCommitUrl'
  | 'getRuntimeGitBlame'

type PublicMethods<T> = Pick<T, keyof T>

/** Picked from the classes, so go-to-definition on the service reaches the method. */
export type RuntimeGitCommandSurface = Pick<
  PublicMethods<RuntimeGitStatusCommands> &
    PublicMethods<RuntimeGitDiffCommands> &
    PublicMethods<RuntimeGitSyncCommands> &
    PublicMethods<RuntimeGitGenerationCommands> &
    PublicMethods<RuntimeGitStagingCommands>,
  RuntimeGitCommandName
>

export function installRuntimeGitCommandSurface(
  target: RuntimeGitCommandSurface,
  commands: RuntimeGitCommands
): void {
  Object.assign(target, {
    getRuntimeGitStatus: commands.getRuntimeGitStatus.bind(commands),
    getRuntimeGitSubmoduleStatus: commands.getRuntimeGitSubmoduleStatus.bind(commands),
    runRuntimeGitUserAct: commands.runRuntimeGitUserAct.bind(commands),
    checkRuntimeGitIgnoredPaths: commands.checkRuntimeGitIgnoredPaths.bind(commands),
    getRuntimeGitRefs: commands.getRuntimeGitRefs.bind(commands),
    getRuntimeGitHistory: commands.getRuntimeGitHistory.bind(commands),
    getRuntimeGitConflictOperation: commands.getRuntimeGitConflictOperation.bind(commands),
    getRuntimeGitMutationInFlight: commands.getRuntimeGitMutationInFlight.bind(commands),
    readRuntimeWorktreeAtRiskLocalFiles:
      commands.readRuntimeWorktreeAtRiskLocalFiles.bind(commands),
    abortRuntimeGitMerge: commands.abortRuntimeGitMerge.bind(commands),
    abortRuntimeGitRebase: commands.abortRuntimeGitRebase.bind(commands),
    continueRuntimeGitRebase: commands.continueRuntimeGitRebase.bind(commands),
    readRuntimeGitRebaseAutoStash: commands.readRuntimeGitRebaseAutoStash.bind(commands),
    switchRuntimeGitBranch: commands.switchRuntimeGitBranch.bind(commands),
    checkoutRuntimeGitBranch: commands.checkoutRuntimeGitBranch.bind(commands),
    listRuntimeGitLocalBranches: commands.listRuntimeGitLocalBranches.bind(commands),
    getRuntimeGitDiff: commands.getRuntimeGitDiff.bind(commands),
    getRuntimeGitBranchCompare: commands.getRuntimeGitBranchCompare.bind(commands),
    getRuntimeGitCommitCompare: commands.getRuntimeGitCommitCompare.bind(commands),
    getRuntimeGitUpstreamStatus: commands.getRuntimeGitUpstreamStatus.bind(commands),
    fetchRuntimeGit: commands.fetchRuntimeGit.bind(commands),
    syncRuntimeGitForkDefaultBranch: commands.syncRuntimeGitForkDefaultBranch.bind(commands),
    syncRuntimeLocalBaseBranch: commands.syncRuntimeLocalBaseBranch.bind(commands),
    undoRuntimeLocalBaseBranchSync: commands.undoRuntimeLocalBaseBranchSync.bind(commands),
    readRuntimeLocalBaseBranchSyncStatus:
      commands.readRuntimeLocalBaseBranchSyncStatus.bind(commands),
    retryRuntimeStaleBase: commands.retryRuntimeStaleBase.bind(commands),
    pullRuntimeGit: commands.pullRuntimeGit.bind(commands),
    fastForwardRuntimeGit: commands.fastForwardRuntimeGit.bind(commands),
    rebaseRuntimeGitFromBase: commands.rebaseRuntimeGitFromBase.bind(commands),
    pushRuntimeGit: commands.pushRuntimeGit.bind(commands),
    getRuntimeGitBranchDiff: commands.getRuntimeGitBranchDiff.bind(commands),
    getRuntimeGitCommitDiff: commands.getRuntimeGitCommitDiff.bind(commands),
    commitRuntimeGit: commands.commitRuntimeGit.bind(commands),
    createRuntimeGitBranch: commands.createRuntimeGitBranch.bind(commands),
    cherryPickRuntimeGit: commands.cherryPickRuntimeGit.bind(commands),
    revertRuntimeGit: commands.revertRuntimeGit.bind(commands),
    sequencerAbortRuntimeGit: commands.sequencerAbortRuntimeGit.bind(commands),
    sequencerContinueRuntimeGit: commands.sequencerContinueRuntimeGit.bind(commands),
    completeRuntimeGitMerge: commands.completeRuntimeGitMerge.bind(commands),
    generateRuntimeCommitMessage: commands.generateRuntimeCommitMessage.bind(commands),
    discoverRuntimeCommitMessageModels: commands.discoverRuntimeCommitMessageModels.bind(commands),
    cancelRuntimeGenerateCommitMessage: commands.cancelRuntimeGenerateCommitMessage.bind(commands),
    generateRuntimePullRequestFields: commands.generateRuntimePullRequestFields.bind(commands),
    cancelRuntimeGeneratePullRequestFields:
      commands.cancelRuntimeGeneratePullRequestFields.bind(commands),
    stageRuntimeGitPath: commands.stageRuntimeGitPath.bind(commands),
    resolveRuntimeGitConflict: commands.resolveRuntimeGitConflict.bind(commands),
    unstageRuntimeGitPath: commands.unstageRuntimeGitPath.bind(commands),
    bulkStageRuntimeGitPaths: commands.bulkStageRuntimeGitPaths.bind(commands),
    bulkUnstageRuntimeGitPaths: commands.bulkUnstageRuntimeGitPaths.bind(commands),
    bulkDiscardRuntimeGitPaths: commands.bulkDiscardRuntimeGitPaths.bind(commands),
    discardRuntimeGitPath: commands.discardRuntimeGitPath.bind(commands),
    getRuntimeGitRemoteFileUrl: commands.getRuntimeGitRemoteFileUrl.bind(commands),
    getRuntimeGitRemoteCommitUrl: commands.getRuntimeGitRemoteCommitUrl.bind(commands),
    getRuntimeGitBlame: commands.getRuntimeGitBlame.bind(commands)
  } satisfies RuntimeGitCommandSurface)
}
