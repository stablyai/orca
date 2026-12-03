import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeAddBaseRef } from '../../../../shared/worktree/base-refs/base-ref'
import type {
  LocalBaseRefRefreshResult,
  LocalBaseRefUpdateSuggestion
} from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { parseGitConfigFlag, resolveGitCommonDir } from '../sparse-checkout/worktree-sparse-state'
import {
  gitExecOptions,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { parseRemoteTrackingLocalBaseRef } from './remote-tracking-local-base-ref'
import { resolveWorktreeBaseCommitOid } from './worktree-base-ref-probe'
import {
  fastForwardCheckedOutLocalBaseAfterCreate,
  getLocalBaseRefUpdateSuggestionForWorktreeCreate,
  refreshLocalBaseRefForWorktreeCreate
} from './worktree-base-refresh'
import { gitConfigWrite } from './worktree-config-write'

export type WorktreeAddBaseContext = {
  effectiveBase: string
  effectiveBaseOid?: string
  /** Never rejects; refresh can overlap creation from the remote-tracking commit. */
  pendingLocalBaseRefRefresh?: Promise<LocalBaseRefRefreshResult | undefined>
  /** Never rejects; read-only drift inspection can overlap checkout/move. */
  pendingLocalBaseRefUpdateSuggestion?: Promise<LocalBaseRefUpdateSuggestion | undefined>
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
  let effectiveBaseOid: string | null = null
  const effectiveBase = await resolveWorktreeAddBaseRef(baseBranch, async (qualifiedRef) => {
    effectiveBaseOid = await resolveWorktreeBaseCommitOid(repoPath, qualifiedRef, options)
    return effectiveBaseOid !== null
  })
  // -b rejects existing branches; refreshing the branch it creates would race its own ref write.
  const createsLocalBaseBranch =
    parseRemoteTrackingLocalBaseRef(baseBranch, effectiveBase, options.remoteTrackingBase)
      ?.localBranch === createdBranch
  const pendingLocalBaseRefRefresh =
    refreshLocalBaseRef && !createsLocalBaseBranch
      ? refreshLocalBaseRefForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options
        ).catch((error: unknown) => {
          // An advisory refresh must not fail a checkout that may already have succeeded.
          console.warn('addWorktree: local base ref refresh failed unexpectedly', error)
          return undefined
        })
      : undefined
  const pendingLocalBaseRefUpdateSuggestion =
    !refreshLocalBaseRef && options.suggestLocalBaseRefUpdate
      ? getLocalBaseRefUpdateSuggestionForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options
        ).catch((error: unknown) => {
          console.warn('addWorktree: local base ref update suggestion failed unexpectedly', error)
          return undefined
        })
      : undefined
  return {
    effectiveBase,
    // Read-only suggestion checks do not mutate refs, so the resolved OID stays valid unless refreshing.
    ...(!refreshLocalBaseRef && effectiveBaseOid ? { effectiveBaseOid } : {}),
    ...(pendingLocalBaseRefRefresh
      ? {
          pendingLocalBaseRefRefresh,
          updateCheckedOutLocalBase: () =>
            fastForwardCheckedOutLocalBaseAfterCreate(repoPath, baseBranch, effectiveBase, options)
        }
      : {}),
    ...(pendingLocalBaseRefUpdateSuggestion ? { pendingLocalBaseRefUpdateSuggestion } : {})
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
