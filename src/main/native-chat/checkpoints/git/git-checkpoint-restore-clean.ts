import { rm } from 'node:fs/promises'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { assertParentContainedInRoot } from './git-checkpoint-file-identity'
import {
  discoverCleanTargetsPreservingLfs,
  type UnopenedFolders
} from './git-checkpoint-clean-discovery'
import type { FindOlderFiles } from './git-checkpoint-clean-older-files'
import { isCaseVariantGitAttributesPath } from './git-checkpoint-lfs-filters'
import {
  isEffectiveGitAttributesPath,
  type LiveGitAttributesTracker
} from './git-checkpoint-live-attributes'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { RawWorkspaceBackup } from './git-checkpoint-raw-backup'

/** Preflight WSL clean paths and seed live LFS/attribute protections before tracked restore mutates `.gitattributes`. */
export async function preflightCleanAndSeedLiveLfs(input: {
  target: CheckpointGitTarget
  topLevel: string
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  hasBackup: boolean
  allRestorePaths: readonly string[]
  cwdPrefix: string
  protectedLfsPaths: Set<string>
  liveAttrsTracker: LiveGitAttributesTracker
}): Promise<void> {
  const trackedAttrPaths: string[] = []
  for (const relPath of input.allRestorePaths) {
    if (
      isCaseVariantGitAttributesPath(relPath) &&
      (await isEffectiveGitAttributesPath(input.topLevel, relPath, input.wslDistro))
    ) {
      trackedAttrPaths.push(relPath)
    }
  }
  if (trackedAttrPaths.length > 0) {
    await input.liveAttrsTracker.syncPathsFromTop(trackedAttrPaths)
  }
  const syncLiveAttributes = (pathsFromCwd: readonly string[]) =>
    input.liveAttrsTracker.syncPathsFromTop(
      pathsFromCwd.map((entry) => `${input.cwdPrefix}${entry}`)
    )
  const liveAttrsEnv = input.liveAttrsTracker.getEnv()
  const liveAttrsGitArgs = input.liveAttrsTracker.getGitArgs()
  const shouldPreflightWsl = Boolean(
    input.wslDistro && (input.hasBackup || input.lfsFilters.length > 0)
  )
  let preRestoreAttrPaths: string[] = []
  if (
    shouldPreflightWsl ||
    (input.lfsFilters.length > 0 &&
      (trackedAttrPaths.length > 0 || input.liveAttrsTracker.hasCoreAttributesSnapshot()))
  ) {
    const discovered = await discoverCleanTargetsPreservingLfs({
      target: input.target,
      longPaths: input.longPaths,
      env: input.env,
      wslDistro: input.wslDistro,
      lfsFilters: input.lfsFilters,
      protectedLfsPaths: input.protectedLfsPaths,
      liveAttrsEnv,
      liveAttrsGitArgs,
      syncLiveAttributes,
      validateHostPaths: shouldPreflightWsl
    })
    preRestoreAttrPaths = discovered.attrPaths
  }
  if (preRestoreAttrPaths.length > 0) {
    await syncLiveAttributes(preRestoreAttrPaths)
  }
}

/** Discover exact non-LFS untracked paths and atomically move them into `backup` (never deleting unbacked saves). Returns whether Git should look again. */
export async function cleanByAtomicMove(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  getLiveAttrsEnv?: () => NodeJS.ProcessEnv | undefined
  getLiveAttrsGitArgs?: () => readonly string[]
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  backup: RawWorkspaceBackup
  assertFolderHolds?: () => Promise<void>
  findOlderFiles?: FindOlderFiles
  unopened?: UnopenedFolders
}): Promise<boolean> {
  const { targets, keptFolderTargets, attrPaths } = await discoverCleanTargetsPreservingLfs({
    ...input,
    liveAttrsEnv: input.getLiveAttrsEnv?.(),
    liveAttrsGitArgs: input.getLiveAttrsGitArgs?.(),
    validateHostPaths: true
  })
  if (attrPaths.length > 0) {
    await input.syncLiveAttributes?.(attrPaths)
  }
  let lookAgain = false
  const distroLinks: string[] = []
  for (const candidate of targets) {
    // Per file: the search took a while, and a sibling worktree can hold the same names.
    await input.assertFolderHolds?.()
    const outcome = await input.backup.moveOutPath(input.target.cwd, candidate, input.wslDistro)
    if (outcome === 'invalid') {
      throw new Error(`Could not move untracked path during restore: ${candidate}`)
    }
    // A program may still write to it, as in a renamed log folder, which must not fail the rewind.
    if (outcome === 'changed' && !keptFolderTargets.has(candidate)) {
      throw new Error(`Untracked file was modified after rewind started: ${candidate}`)
    }
    if (outcome === 'distro-link') {
      distroLinks.push(candidate)
    }
    // Windows can call a file missing that Git still lists, as behind a Linux symlink.
    if (outcome === 'moved' || outcome === 'missing') {
      lookAgain = true
    }
  }
  if (distroLinks.length > 0) {
    await input.assertFolderHolds?.()
    await input.backup.removeDistroLinks(input.target.cwd, distroLinks, input.wslDistro)
    lookAgain = true
  }
  return lookAgain
}

/** Clean untracked non-LFS paths when restoring without a rollback backup. */
export async function cleanWithoutBackup(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  getLiveAttrsEnv?: () => NodeJS.ProcessEnv | undefined
  getLiveAttrsGitArgs?: () => readonly string[]
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  findOlderFiles?: FindOlderFiles
  unopened?: UnopenedFolders
}): Promise<boolean> {
  const { targets, keptFiles, attrPaths } = await discoverCleanTargetsPreservingLfs({
    ...input,
    liveAttrsEnv: input.getLiveAttrsEnv?.(),
    liveAttrsGitArgs: input.getLiveAttrsGitArgs?.(),
    validateHostPaths: false
  })
  if (targets.length === 0) {
    return false
  }
  if (attrPaths.length > 0) {
    await input.syncLiveAttributes?.(attrPaths)
  }
  if (!keptFiles && input.lfsFilters.length === 0) {
    const cleaned = await runCheckpointGit(
      input.target,
      [...input.longPaths, 'clean', '-fd', '--', '.'],
      { env: { ...input.env, LC_ALL: 'C' }, allowNonZeroExit: true, terminationBarrier: true }
    )
    return cleaned.exitCode === 0 && /^Removing /m.test(cleaned.stdout)
  }
  const resolvedTargets: { hostBaseDir: string; hostPath: string }[] = []
  for (const candidate of targets) {
    const resolved = resolveContainedHostTarget(input.target.cwd, candidate, input.wslDistro)
    if (!resolved) {
      throw new Error(`Could not remove untracked path during restore: ${candidate}`)
    }
    await assertParentContainedInRoot(resolved.hostBaseDir, resolved.hostPath)
    resolvedTargets.push(resolved)
  }
  for (const resolved of resolvedTargets) {
    await rm(resolved.hostPath, { recursive: true, force: true })
  }
  return true
}

/** Run up to 4 cleanup passes (handling newly removed `.gitignore` layers) while preserving LFS paths. */
export async function runRestoreCleanPasses(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths: Set<string>
  getLiveAttrsEnv?: () => NodeJS.ProcessEnv | undefined
  getLiveAttrsGitArgs?: () => readonly string[]
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  backup: RawWorkspaceBackup | undefined
  assertFolderHolds?: () => Promise<void>
  recreateWorkspace: () => Promise<unknown>
  findOlderFiles?: FindOlderFiles
  unopened?: UnopenedFolders
}): Promise<void> {
  await input.recreateWorkspace()
  if (input.backup) {
    let lookAgain = await cleanByAtomicMove({ ...input, backup: input.backup })
    for (let pass = 1; pass < 4 && lookAgain; pass++) {
      await input.recreateWorkspace()
      lookAgain = await cleanByAtomicMove({ ...input, backup: input.backup })
    }
    if (lookAgain) {
      await input.recreateWorkspace()
      const remaining = await discoverCleanTargetsPreservingLfs({
        ...input,
        liveAttrsEnv: input.getLiveAttrsEnv?.(),
        liveAttrsGitArgs: input.getLiveAttrsGitArgs?.()
      })
      if (remaining.targets.length > 0) {
        throw new Error('Could not clean the checkpoint workspace: untracked files remain.')
      }
    }
    return
  }
  for (let pass = 0; pass < 4; pass++) {
    await input.recreateWorkspace()
    if (!(await cleanWithoutBackup(input))) {
      break
    }
  }
}
