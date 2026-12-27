import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { readGitConfigSnapshot } from '../../../../shared/git/commands/git-config-snapshot-runner'
import { isRemoteDefaultBranch } from '../../../../shared/git/remotes/git-configured-branch-target'
import { gitRefTargetsBranchOnRemote } from '../../../../shared/git/remotes/git-remote-branch-name'
import { resolveGitDefaultPushRemote } from '../../../../shared/git/remotes/preferred-git-remote'
import type { LocalBaseRefRefreshResult } from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { parseGitConfigFlag, resolveGitCommonDir } from '../sparse-checkout/worktree-sparse-state'
import {
  gitExecOptions,
  type AddWorktreeOptions,
  type AddWorktreeResult,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { parseRemoteTrackingLocalBaseRef } from './remote-tracking-local-base-ref'
import { resolveEffectiveWorktreeBase } from './worktree-base-ref-probe'
import { gitConfigWrite } from './worktree-config-write'

export type WorktreeAddBaseContext = Pick<AddWorktreeResult, 'localBaseRefUpdateSuggestion'> & {
  effectiveBase: string
  effectiveBaseOid?: string
  /** Never rejects; refresh can overlap creation from the remote-tracking commit. */
  pendingLocalBaseRefRefresh?: Promise<LocalBaseRefRefreshResult | undefined>
  /** Call once the create succeeded; updates a checked-out base in the background. */
  updateCheckedOutLocalBase?: () => void
}

export async function resolveWorktreeAddBaseContext(
  repoPath: string,
  baseBranch: string,
  refreshLocalBaseRef: boolean,
  options: AddWorktreeOptions,
  createdBranch: string
): Promise<WorktreeAddBaseContext> {
  const { verifiedBase } = options
  const { effectiveBase, effectiveBaseOid } =
    verifiedBase?.baseBranch === baseBranch && !options.remoteTrackingBase
      ? verifiedBase
      : await resolveEffectiveWorktreeBase(
          repoPath,
          baseBranch,
          options.remoteTrackingBase,
          options
        )
  // -b rejects existing branches; refreshing the branch it creates would race its own ref write.
  const createsLocalBaseBranch =
    parseRemoteTrackingLocalBaseRef(baseBranch, effectiveBase, options.remoteTrackingBase)
      ?.localBranch === createdBranch
  const verifiedOid = effectiveBaseOid ?? undefined
  const refreshesLocalBase = refreshLocalBaseRef && !createsLocalBaseBranch
  const suggestsLocalBaseUpdate = !refreshLocalBaseRef && options.suggestLocalBaseRefUpdate
  // Base-ref refresh/suggestion only runs on opted-in creates; keep it out of eager main.
  const baseRefresh =
    refreshesLocalBase || suggestsLocalBaseUpdate ? await import('./worktree-base-refresh') : null
  const pendingLocalBaseRefRefresh =
    refreshesLocalBase && baseRefresh
      ? baseRefresh
          .refreshLocalBaseRefForWorktreeCreate(
            repoPath,
            baseBranch,
            effectiveBase,
            options.remoteTrackingBase,
            options,
            verifiedOid
          )
          .catch((error: unknown) => {
            // An advisory refresh must not fail a checkout that may already have succeeded.
            console.warn('addWorktree: local base ref refresh failed unexpectedly', error)
            return undefined
          })
      : undefined
  const localBaseRefUpdateSuggestion =
    suggestsLocalBaseUpdate && baseRefresh
      ? await baseRefresh.getLocalBaseRefUpdateSuggestionForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options,
          verifiedOid
        )
      : undefined
  return {
    effectiveBase,
    // Share the verified commit OID across checkout, prepared finalization, and local base refresh.
    ...(verifiedOid ? { effectiveBaseOid: verifiedOid } : {}),
    ...(pendingLocalBaseRefRefresh && baseRefresh
      ? {
          pendingLocalBaseRefRefresh,
          updateCheckedOutLocalBase: () =>
            baseRefresh.fastForwardCheckedOutLocalBaseAfterCreate(
              repoPath,
              baseBranch,
              effectiveBase,
              options,
              verifiedOid
            )
        }
      : {}),
    ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
  }
}

export async function persistWorktreeCreationBase(
  worktreePath: string,
  branch: string,
  effectiveBase: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const configKey = `branch.${branch}.base`
  try {
    await gitConfigWrite(
      ['config', '--local', '--replace-all', configKey, effectiveBase],
      worktreePath,
      options
    )
  } catch (error) {
    console.warn(`addWorktree: failed to set ${configKey} for ${worktreePath}`, error)
    try {
      // Clear stale lineage if replacing reused branch metadata fails.
      await gitConfigWrite(['config', '--local', '--unset-all', configKey], worktreePath, options)
    } catch (unsetError) {
      console.warn(
        `addWorktree: failed to unset stale ${configKey} for ${worktreePath}`,
        unsetError
      )
    }
  }
}

async function hasLocalPushAutoSetupRemoteConfig(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  if (wslDistroForCommand(worktreePath, options.wslDistro)) {
    return false
  }
  try {
    const gitDir = await resolveGitDir(worktreePath, options)
    const commonDir = await resolveGitCommonDir(gitDir)
    const sharedConfig = await readFile(join(commonDir, 'config'), 'utf8')
    return parseGitConfigFlag(sharedConfig, 'push', 'autosetupremote') !== undefined
  } catch {
    return false
  }
}

export async function configurePushAutoSetupRemote(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  try {
    if (await hasLocalPushAutoSetupRemoteConfig(worktreePath, options)) {
      return
    }
    // Honor explicit config at any scope.
    let alreadySet = false
    try {
      await gitExecFileAsync(['config', '--get', 'push.autoSetupRemote'], {
        ...gitExecOptions(worktreePath, options)
      })
      alreadySet = true
    } catch (readError) {
      // Why: exit 1 means unset; other codes are real read failures and must not overwrite config.
      const code = (readError as { code?: unknown })?.code
      if (code !== 1) {
        throw readError
      }
    }
    if (!alreadySet) {
      await gitConfigWrite(
        ['config', '--local', 'push.autoSetupRemote', 'true'],
        worktreePath,
        options
      )
    }
  } catch (error) {
    console.warn(`addWorktree: failed to set push.autoSetupRemote for ${worktreePath}`, error)
  }
}

/** Track a same-name remote base; other newly created branches stay untracked. */
export async function trackSameNameRemoteBase(
  worktreePath: string,
  branch: string,
  baseBranch: string,
  effectiveBase: string,
  options: AddWorktreeOptions
): Promise<boolean> {
  if (!effectiveBase.startsWith('refs/remotes/')) {
    return false
  }
  const parsed = parseRemoteTrackingLocalBaseRef(
    baseBranch,
    effectiveBase,
    options.remoteTrackingBase
  )
  if (parsed?.localBranch !== branch) {
    return false
  }
  try {
    // Git 1.8+ resolves slash-containing remote names via fetch refspecs without another probe.
    await gitConfigWrite(
      ['branch', '--set-upstream-to', effectiveBase, branch],
      worktreePath,
      options
    )
    return true
  } catch (error) {
    console.warn(`addWorktree: failed to track ${effectiveBase} for ${branch}`, error)
    return false
  }
}

/** Track a reused branch's same-name remote base unless that would change where it pushes. */
export async function trackReusedBranchRemoteBase(
  worktreePath: string,
  branch: string,
  options: AddWorktreeOptions
): Promise<void> {
  const { remoteTrackingBase } = options
  if (remoteTrackingBase?.branch !== branch) {
    return
  }
  const { base, ref } = remoteTrackingBase
  const runGit = (args: string[]) => gitExecFileAsync(args, gitExecOptions(worktreePath, options))
  try {
    const config = await readGitConfigSnapshot(runGit)
    if (config.has(`branch.${branch}.remote`) || config.has(`branch.${branch}.merge`)) {
      return
    }
    const remote = await resolveGitDefaultPushRemote(runGit)
    if (ref !== `refs/remotes/${remote}/${branch}`) {
      return
    }
    // Push refuses an upstream equal to the recorded base, except a non-default branch on origin.
    const recordedBase = config.get(`branch.${branch}.base`)?.at(-1)
    if (
      gitRefTargetsBranchOnRemote(recordedBase, remote, branch) &&
      (remote !== 'origin' || (await isRemoteDefaultBranch(runGit, remote, branch)))
    ) {
      return
    }
  } catch (error) {
    console.warn(`addWorktree: failed to read the push setup of ${branch}`, error)
    return
  }
  await trackSameNameRemoteBase(worktreePath, branch, base, ref, options)
}
