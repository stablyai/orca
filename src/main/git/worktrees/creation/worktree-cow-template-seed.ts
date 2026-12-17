import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { measureRetargetDivergence } from './worktree-base-divergence'
import { hasMatchingOnBranchIncludeInNulConfig } from './worktree-checkout-reuse-config'
import {
  cloneWorktreeWithCowHelper,
  isCowHelperSupportedPlatform
} from './worktree-cow-clone-helper'
import {
  clearCowTemplateIdleTimer,
  cowTemplates,
  discardCowTemplateEntry,
  getReadyCowTemplate,
  markCowTemplateIneligible,
  readEffectiveCheckoutConfigState,
  releaseCowTemplateCloner
} from './worktree-cow-template-registry'
import {
  WorktreePreparationLockOwnershipError,
  verifyWorktreePreparationLockAtPath
} from './worktree-preparation-lock'

export type CowTemplateSeedOutcome = 'seeded' | 'fallback' | 'target-exists'

const GITATTRIBUTES_DIFF_TIMEOUT_MS = 5_000

/** True when any .gitattributes file differs between commits (or the check fails); fails closed. */
async function hasGitAttributesChanged(
  repoPath: string,
  fromOid: string,
  toOid: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      [
        'diff',
        '--quiet',
        '--end-of-options',
        fromOid,
        toOid,
        '--',
        '.gitattributes',
        ':(glob)**/.gitattributes'
      ],
      {
        ...gitExecOptions(repoPath, options),
        timeout: GITATTRIBUTES_DIFF_TIMEOUT_MS
      }
    )
    return false
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return true
  }
}

/**
 * Seed a freshly registered `--no-checkout` worktree by CoW-cloning from a ready clean template.
 * Returns `'seeded'` when materialized, `'target-exists'` when a foreign directory already occupies `dstDir`,
 * or `'fallback'` when `dstDir` is absent so the caller can restore `.git` and reset.
 */
export async function trySeedWorktreeFromReadyCowTemplate(args: {
  repoPath: string
  workspaceRoot: string
  dstDir: string
  gitFileContent: string
  dstGitDir: string
  targetHead: string
  /** Target branch attached to `dstGitDir`, or null for detached prepared checkouts. */
  branch: string | null
  /** True only for detached prepared worktrees whose HEAD may still lag behind `targetHead`. */
  resetToTargetHead?: boolean
  options: GitWorktreeExecOptions
}): Promise<CowTemplateSeedOutcome> {
  const {
    repoPath,
    workspaceRoot,
    dstDir,
    gitFileContent,
    dstGitDir,
    targetHead,
    branch,
    resetToTargetHead = false,
    options
  } = args
  if (
    process.env.GIT_INDEX_FILE ||
    !isCowHelperSupportedPlatform() ||
    wslDistroForCommand(repoPath, options.wslDistro)
  ) {
    return 'fallback'
  }
  const entry = getReadyCowTemplate(repoPath, workspaceRoot)
  if (!entry) {
    return 'fallback'
  }
  const targetHashLen: 20 | 32 = targetHead.length === 64 ? 32 : 20
  if (entry.hashLen !== targetHashLen) {
    return 'fallback'
  }

  entry.activeCloners += 1
  clearCowTemplateIdleTimer(entry)
  let clonedDir = false
  try {
    if (entry.retired) {
      return 'fallback'
    }
    const headMatches = entry.headOid === targetHead
    if (!entry.commonDir || entry.configFingerprint === null) {
      void discardCowTemplateEntry(entry)
      return 'fallback'
    }
    const lockPromise = verifyWorktreePreparationLockAtPath(
      entry.lockPath,
      entry.lockReason,
      options.signal
    )
    const configPromise = readEffectiveCheckoutConfigState(
      repoPath,
      entry.commonDir,
      options,
      dstGitDir
    )
    // Observe rejection at creation so an abort during lockPromise never triggers unhandledRejection.
    void configPromise.catch(() => {})

    try {
      await lockPromise
    } catch (error) {
      if (error instanceof WorktreePreparationLockOwnershipError) {
        void discardCowTemplateEntry(entry)
        return 'fallback'
      }
      if (options.signal?.aborted) {
        throw error
      }
      return 'fallback'
    }

    const currentConfig = await configPromise
    if (currentConfig === null) {
      // Destination config read failed; fall back without discarding a template other creates can still use.
      return 'fallback'
    }
    if (
      branch !== null &&
      hasMatchingOnBranchIncludeInNulConfig(currentConfig.configText, branch)
    ) {
      // Branch-conditional includes apply only to matching branches; keep the detached template for others.
      return 'fallback'
    }
    // Retire the template if effective local/global/included checkout or filter config changed.
    if (currentConfig.fingerprint !== entry.configFingerprint) {
      void discardCowTemplateEntry(entry)
      return 'fallback'
    }

    if (!headMatches) {
      const [divergence, attributesChanged] = await Promise.all([
        measureRetargetDivergence(repoPath, entry.headOid, targetHead, {
          admissionTier: options.admissionTier,
          signal: options.signal
        }),
        hasGitAttributesChanged(repoPath, entry.headOid, targetHead, options)
      ])
      if (divergence !== 'within' || attributesChanged) {
        // Retire stale or .gitattributes-divergent templates so native reset applies full rules.
        void discardCowTemplateEntry(entry)
        return 'fallback'
      }
    }

    const outcome = await cloneWorktreeWithCowHelper({
      templateDir: entry.templatePath,
      dstDir,
      stageParentDir: dirname(entry.templatePath),
      gitFileContent,
      srcIndex: join(entry.gitDir, 'index'),
      dstIndex: join(dstGitDir, 'index'),
      hashLen: entry.hashLen,
      signal: options.signal,
      timeoutMs: options.timeout ?? resolveWorktreeAddTimeoutMs()
    })
    if (outcome === 'exists') {
      return 'target-exists'
    }
    if (outcome !== 'cloned') {
      if (outcome === 'index-unsupported' || outcome === 'unsupported') {
        // Negatively cache only if this template still owns the key so a retired clone never hides its replacement.
        if (!entry.retired && cowTemplates.get(entry.key) === entry) {
          markCowTemplateIneligible(entry.key)
        }
        void discardCowTemplateEntry(entry)
      }
      return 'fallback'
    }
    clonedDir = true

    if (!headMatches) {
      const workers = await checkoutWorkersGitArgs(repoPath, options)
      // Match `git worktree add` (`--no-recurse-submodules`) so `submodule.recurse=true` never fails on fresh checkouts.
      const resetArgs = resetToTargetHead
        ? [...workers, 'reset', '--hard', '--no-recurse-submodules', targetHead]
        : [...workers, 'reset', '--hard', '--no-recurse-submodules']
      await gitExecFileAsync(resetArgs, {
        ...gitExecOptions(dstDir, options),
        admissionClass: 'checkout',
        timeout: options.timeout ?? resolveWorktreeAddTimeoutMs()
      })
    } else if (resetToTargetHead) {
      // A detached prepared checkout registered pre-fetch may still have an older HEAD even when the template matches targetHead.
      const currentHead = await readFile(join(dstGitDir, 'HEAD'), 'utf8')
        .then((raw) => raw.trim())
        .catch(() => '')
      if (currentHead !== targetHead) {
        await gitExecFileAsync(
          ['update-ref', '--no-deref', 'HEAD', targetHead],
          gitExecOptions(dstDir, options)
        )
      }
    }
    return 'seeded'
  } catch (error) {
    if (clonedDir) {
      await rm(dstDir, { recursive: true, force: true }).catch(() => {})
    }
    if (options.signal?.aborted) {
      throw error
    }
    return 'fallback'
  } finally {
    releaseCowTemplateCloner(entry)
  }
}
