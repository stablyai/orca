import { findGitSubcommandIndex } from '../../../../shared/git/commands/git-command-classification'
import { GIT_MERGE_PREVIEW_TIMEOUT_MS } from '../../../../shared/git/commands/git-command-timeout'
import {
  branchHasNoUnmergedChangesOnAnyTarget,
  branchHasNoUnmergedChangesWithLazyTargetRefresh,
  getBranchCleanupTargetRefs,
  isLocalTargetRef,
  type GitBranchCleanupExecOptions
} from '../../../../shared/git/branches/git-branch-cleanup'
import {
  createUnlandedProofMemo,
  UnlandedBranchProofs
} from '../../../../shared/git/branches/git-branch-unlanded-memo'
import { readCommitPairScope } from '../../source-control/comparisons/commit-pair-cache'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { createLocalGitObjectQuarantine } from '../../objects/local-git-object-quarantine'
import { withRepositoryGitCause } from '../../repository-git-cause'
import {
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../../worktrees/worktree-operation-options'

const unlandedProofs = new UnlandedBranchProofs()

/** Git's proof that a local branch adds no changes to a target, squash and rebase merges included. */
export async function localBranchHasNoUnmergedChanges(args: {
  cwd: string
  branchName: string
  /** Optional commit OID already read for `branchName`; avoids re-resolving and locks the proof to that tip. */
  branchOid?: string
  /** Defaults to the branch-cleanup targets, which include `cwd`'s HEAD: pass explicit refs from a linked worktree. */
  targetRefs?: string[]
  /** Request a refresh for removal. Explicit offline callers may supply pinned commit OIDs. */
  refreshRemoteTargets: boolean
  options?: GitWorktreeExecOptions
}): Promise<boolean> {
  const { cwd, branchName, refreshRemoteTargets: requestedRefresh } = args
  // Settle the project's WSL route first so quarantine and capability caches match the Git that runs.
  const options = routeLocalGitOptions({ ...args.options, cwd })
  // Background removal must neither fetch nor trust stale remote-tracking refs.
  const backgroundLocalOnly = requestedRefresh && options.backgroundBranchProof
  const effectiveRefresh = requestedRefresh && !backgroundLocalOnly
  const quarantine = createLocalGitObjectQuarantine(cwd, options)
  const runGit = (argv: string[], execOptions?: GitBranchCleanupExecOptions) => {
    // Quarantined runs are always offline; only unquarantined runs (the target refresh) may reach a remote.
    const run = (
      quarantineEnv: NodeJS.ProcessEnv | undefined,
      observeQuarantinedTermination?: (terminated: Promise<void>) => void
    ) => {
      const env = effectiveRefresh ? quarantineEnv : offlineGitEnv(quarantineEnv)
      const execOptionsForCwd = gitExecOptions(cwd, options)
      if (
        options.backgroundBranchProof &&
        (argv[findGitSubcommandIndex(argv)] === 'merge-tree' || execOptions?.discardWrittenObjects)
      ) {
        execOptionsForCwd.timeout = Math.min(
          execOptionsForCwd.timeout ?? Infinity,
          GIT_MERGE_PREVIEW_TIMEOUT_MS
        )
      }
      const callerObserver = execOptionsForCwd.observeChildTermination
      // Why: a replacement ref could show the proof a history the branch's stored commits never had.
      return gitExecFileAsync(['--no-replace-objects', ...argv], {
        ...execOptionsForCwd,
        ...(execOptions?.stdin !== undefined ? { stdin: execOptions.stdin } : {}),
        ...(execOptions?.encoding ? { encoding: execOptions.encoding } : {}),
        ...(env ? { env } : {}),
        ...(observeQuarantinedTermination
          ? {
              observeChildTermination: (terminated: Promise<void>, writes: boolean) => {
                callerObserver?.(terminated, writes)
                observeQuarantinedTermination(terminated)
              }
            }
          : {})
      })
    }
    return execOptions?.discardWrittenObjects ? quarantine.run(run) : run(undefined)
  }
  // Per worktree: its config and attributes can steer merge-tree and diff.
  const readScope = async (): Promise<string | null> => {
    const scope = await readCommitPairScope(cwd, { wslDistro: options.wslDistro })
    return scope === null ? null : JSON.stringify([options.wslDistro ?? null, cwd, scope])
  }
  return withRepositoryGitCause(
    cwd,
    options,
    { family: 'refs', reason: 'branch-merged-check', cache: 'uncached' },
    async () => {
      const [targetRefs, scope] = await Promise.all([
        args.targetRefs
          ? Promise.resolve(args.targetRefs)
          : getBranchCleanupTargetRefs(runGit, branchName),
        readScope()
      ])
      return withLocalGitCapabilityCacheForExecution(
        { cwd, wslDistro: options.wslDistro, signal: options.signal },
        (capabilities) => {
          const memo =
            scope === null
              ? undefined
              : createUnlandedProofMemo({
                  proofs: unlandedProofs,
                  scope,
                  rereadScope: readScope,
                  runGit,
                  capabilities
                })
          return effectiveRefresh
            ? branchHasNoUnmergedChangesWithLazyTargetRefresh(
                runGit,
                branchName,
                targetRefs,
                capabilities,
                memo,
                args.branchOid
              )
            : branchHasNoUnmergedChangesOnAnyTarget(
                runGit,
                branchName,
                backgroundLocalOnly ? targetRefs.filter(isLocalTargetRef) : targetRefs,
                capabilities,
                memo,
                args.branchOid
              )
        }
      )
    }
  )
}
