import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { measureRetargetDivergence } from './worktree-base-divergence'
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
  readRepoConfigFingerprint,
  releaseCowTemplateCloner
} from './worktree-cow-template-registry'
import {
  WorktreePreparationLockOwnershipError,
  verifyWorktreePreparationLockAtPath
} from './worktree-preparation-lock'

export type CowTemplateSeedOutcome = 'seeded' | 'fallback' | 'target-exists'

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
    try {
      await verifyWorktreePreparationLockAtPath(entry.lockPath, entry.lockReason, options.signal)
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

    if (entry.configPath && entry.configFingerprint !== null) {
      // Retire the template if repo config (e.g. core.autocrlf, sparseCheckout) changed since build.
      const currentFingerprint = await readRepoConfigFingerprint(entry.configPath)
      if (currentFingerprint !== entry.configFingerprint) {
        void discardCowTemplateEntry(entry)
        return 'fallback'
      }
    }

    const headMatches = entry.headOid === targetHead
    if (!headMatches) {
      const divergence = await measureRetargetDivergence(repoPath, entry.headOid, targetHead, {
        admissionTier: options.admissionTier,
        signal: options.signal
      })
      if (divergence !== 'within') {
        // Retire a stale template so subsequent creates rebuild it near the active base commit.
        void discardCowTemplateEntry(entry)
        return 'fallback'
      }
    }

    const outcome = await cloneWorktreeWithCowHelper({
      templateDir: entry.templatePath,
      dstDir,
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
      // Bare `reset --hard` updates index+tree to HEAD without moving an attached branch; detached prep may advance HEAD.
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
