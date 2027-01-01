import { randomUUID } from 'node:crypto'
import { link, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  privateObjectsEnv,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  isWorkspaceIgnored,
  readCaptureConfig,
  resolveCaptureRepository,
  resolveLocalGitCommonDir,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'
import { listPopulatedSubmodules } from './git-checkpoint-restore-inspect'
import {
  isGitAutocrlfActive,
  listUnbornNestedRepoExclusions
} from './git-checkpoint-capture-config'
import {
  captureIndexFingerprint,
  claimCaptureIndex,
  dropCaptureIndex,
  lastGitConfigValue,
  locateCaptureIndex,
  parseGitBool,
  saveCaptureIndex,
  StaleCaptureIndexError,
  type ClaimedCaptureIndex
} from './git-checkpoint-capture-index'
import { CheckpointDiskSpaceError, diskSpaceCheck } from './git-checkpoint-disk-space'
import type { CaptureLook } from './git-checkpoint-capture-look'
import {
  attributesChangedBetweenTrees,
  type CaptureIndexLocation
} from './git-checkpoint-index-staleness'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { stageCheckpointFilesLfsSafe } from './git-checkpoint-lfs-stage'
import { exists, publishPrivateGitObjects } from './git-checkpoint-objects'
import {
  PRIVATE_OBJDIR_PREFIX,
  privateObjdirsInUse,
  sweepStaleCheckpointScratch
} from './git-checkpoint-scratch-sweep'
import { captureHeadCheckpoint, resolveCleanHead, seedCaptureIndex } from './git-checkpoint-seed'
import { commitCheckpointTree, writeCheckpointTree } from './git-checkpoint-tree'
import { CheckpointUnreadFileError } from './git-checkpoint-unread-files'
import { captureWslCheckpoint } from './git-checkpoint-wsl-capture'

const WORKSPACE_FILES_MAX_BUFFER = 16 * 1024 * 1024
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 128

type CaptureOptions = {
  includeSubmodules?: boolean
  /** Keep the staged index and its objects for the next capture, but publish no checkpoint. */
  indexOnly?: boolean
  /** Asked before new objects are published; false discards them. */
  mayStore?: (bytes: number) => boolean
  look?: CaptureLook
}

export type CaptureGitCheckpointResult = {
  commitOid: string
  gitCommonDir: string | null
}

async function capturePopulatedSubmodules(
  target: CheckpointGitTarget,
  checkpointRef: string,
  topLevel: string | undefined,
  options: CaptureOptions
): Promise<void> {
  if (options.includeSubmodules === false) {
    return
  }
  if (!checkpointWslDistro(target.cwd, target.wslDistro)) {
    const modulesRoot = topLevel ?? (await resolveLocalGitTopLevel(target.cwd)) ?? target.cwd
    if (!(await exists(path.join(modulesRoot, '.gitmodules')))) {
      return
    }
  }
  for (const subCwd of await listPopulatedSubmodules(target)) {
    await captureWorkingTree({ ...target, cwd: subCwd }, checkpointRef, {
      ...options,
      includeSubmodules: false,
      look: undefined
    })
  }
}

function trackChildExits(
  target: CheckpointGitTarget,
  pending: Set<Promise<void>>
): CheckpointGitTarget {
  if (target.terminationBarrier) {
    return target
  }
  return {
    ...target,
    onChildTermination: (ended) => {
      target.onChildTermination?.(ended)
      pending.add(ended)
      const forget = (): void => {
        pending.delete(ended)
      }
      void ended.then(forget, forget)
    }
  }
}

/** The look compared files with the kept index as it was, not as changed to follow HEAD. */
function reusableDirtyFiles(
  { dirty }: CaptureLook,
  claim: ClaimedCaptureIndex | undefined
): CaptureLook['dirty'] {
  return claim && !claim.updated && dirty?.tree === claim.tree ? dirty : undefined
}

async function requireClaimedBlobs(claim: ClaimedCaptureIndex | undefined): Promise<void> {
  if (claim && !(await claim.blobsExist)) {
    throw new StaleCaptureIndexError()
  }
}

/** One capture's own files, inside the repository so they can be linked and moved into place. */
type CaptureScratch = {
  tempIndexPath: string
  keptIndexPath: string
  privateObjects: string
}

async function removeCaptureScratch(scratch: CaptureScratch): Promise<boolean> {
  const results = await Promise.allSettled([
    rm(scratch.tempIndexPath, { force: true }),
    rm(`${scratch.tempIndexPath}.lock`, { force: true }),
    rm(scratch.keptIndexPath, { force: true }),
    rm(scratch.privateObjects, { recursive: true, force: true })
  ])
  return results.every((result) => result.status === 'fulfilled')
}

/** Gives the folder up to the sweep. If the removal failed (on Windows a timed-out Git child can
 *  still hold files open), one more try runs first, once `exits` settle; the caller isn't delayed. */
function releaseCaptureScratch(
  scratch: CaptureScratch,
  removed: boolean,
  exits: readonly Promise<void>[]
): void {
  const release = () => privateObjdirsInUse.delete(path.basename(scratch.privateObjects))
  if (removed || exits.length === 0) {
    release()
    return
  }
  void Promise.allSettled(exits).then(async () => {
    await removeCaptureScratch(scratch)
    release()
  })
}

/** The error to give up with; undefined when leaving out some nested repositories may help. */
function finalStagingError(error: unknown, intoKeptIndex: boolean): unknown {
  if (error instanceof CheckpointDiskSpaceError) {
    return error
  }
  if (intoKeptIndex) {
    return new StaleCaptureIndexError()
  }
  return error instanceof CheckpointUnreadFileError ? error : undefined
}

async function captureOnce(
  rawTarget: CheckpointGitTarget,
  checkpointRef: string,
  rebuildIndex: boolean,
  options: CaptureOptions
): Promise<CaptureGitCheckpointResult | null> {
  const look = options.look ?? {}
  const { gitCommonDir, indexPath, topLevel, prefix, headExists, head } =
    look.repository ?? (await resolveCaptureRepository(rawTarget))
  const token = randomUUID()
  const tempIndexPath = path.join(gitCommonDir, `orca-checkpoint-index-${token}`)
  const keptIndexPath = `${tempIndexPath}.keep`
  const sharedObjects = path.join(gitCommonDir, 'objects')
  const privateObjects = await mkdtemp(path.join(sharedObjects, PRIVATE_OBJDIR_PREFIX))
  const scratch: CaptureScratch = { tempIndexPath, keptIndexPath, privateObjects }
  privateObjdirsInUse.add(path.basename(privateObjects))
  const privateLfs = path.join(privateObjects, 'lfs')
  void sweepStaleCheckpointScratch(gitCommonDir)
  const pendingChildExits = new Set<Promise<void>>()
  const target = trackChildExits(rawTarget, pendingChildExits)
  const lfsStorageConfig = ['-c', `lfs.storage=${privateLfs}`] as const
  const commitEnv = buildCheckpointEnv({
    ...CHECKPOINT_IDENTITY_ENV,
    GIT_INDEX_FILE: tempIndexPath,
    ...privateObjectsEnv(privateObjects, sharedObjects)
  })
  const longPaths = checkpointLongPathsArgs(target.wslDistro)
  let claimed: CaptureIndexLocation | undefined
  try {
    const config = look.config ?? (await readCaptureConfig(target))
    const lfsFilters = listLfsFilterNames(config.stdout)
    const autocrlfActive = isGitAutocrlfActive(lastGitConfigValue(config.stdout, 'core.autocrlf'))
    const sparseValue = lastGitConfigValue(config.stdout, 'core.sparsecheckout')
    let sparseCheckout = sparseValue !== undefined && parseGitBool(sparseValue)
    if (sparseCheckout) {
      const help = await runCheckpointGit(target, ['add', '-h'], { allowNonZeroExit: true })
      sparseCheckout = /--(?:\[no-\])?sparse\b/.test(`${help.stdout}${help.stderr}`)
    }
    // A look at the kept index is only taken when the workspace is not ignored.
    const workspaceIgnored = look.dirty ? false : await isWorkspaceIgnored(target, prefix)
    const captureIndex =
      topLevel === undefined || sparseCheckout || workspaceIgnored
        ? undefined
        : {
            location: locateCaptureIndex({ gitCommonDir, checkpointRef, cwd: target.cwd }),
            fingerprint: await captureIndexFingerprint({
              target,
              config: `${config.exitCode}\0${config.stdout}`,
              gitCommonDir,
              topLevel,
              prefix
            })
          }
    if (options.indexOnly && captureIndex === undefined) {
      throw new Error('checkpoint index cannot be kept for this workspace')
    }
    const claim =
      captureIndex === undefined || rebuildIndex
        ? undefined
        : await claimCaptureIndex({
            target,
            ...captureIndex,
            topLevel: topLevel!,
            prefix,
            head,
            indexFile: tempIndexPath,
            env: commitEnv,
            looked: look.dirty
          })
    const previousTree = claim?.tree
    claimed = previousTree === undefined ? undefined : captureIndex?.location
    if (headExists && previousTree === undefined) {
      await seedCaptureIndex({
        target,
        indexPath,
        tempIndexPath,
        sparseCheckout,
        autocrlfActive,
        lfsStorageConfig,
        lfsFilters,
        env: commitEnv
      })
    } else if (previousTree === undefined) {
      // A rejected claim can leave its index here, and no seed replaces it.
      await rm(tempIndexPath, { force: true })
    }
    const stageFiles = (exclusions: readonly string[]) =>
      stageCheckpointFilesLfsSafe({
        target,
        topLevel: topLevel ?? target.cwd,
        longPaths,
        privateLfs,
        sparseCheckout,
        updateOnly: workspaceIgnored,
        exclusions,
        lfsFilters,
        known: reusableDirtyFiles(look, claim),
        env: commitEnv,
        // Only a pass without the short capture budget can write enough to fill the disk.
        ...(options.indexOnly
          ? { beforeHashing: diskSpaceCheck(sharedObjects, topLevel ?? target.cwd, target.signal) }
          : {})
      })
    let unopenedFolders: string[]
    try {
      unopenedFolders = await stageFiles([])
    } catch (error) {
      const final = finalStagingError(error, previousTree !== undefined)
      if (final !== undefined) {
        throw final
      }
      const exclusions = await listUnbornNestedRepoExclusions(
        target,
        longPaths,
        commitEnv,
        WORKSPACE_FILES_MAX_BUFFER,
        CHECKPOINT_RECOVERY_MAX_CANDIDATES
      )
      if (exclusions.length === 0) {
        throw error
      }
      unopenedFolders = await stageFiles(exclusions)
    }
    await requireClaimedBlobs(claim)
    const treeOid = await writeCheckpointTree({
      target,
      lfsStorageConfig,
      lfsFilters,
      env: commitEnv
    })
    const stale =
      previousTree !== undefined &&
      attributesChangedBetweenTrees({ target, previousTree, tree: treeOid, env: commitEnv })
    void Promise.resolve(stale).catch(() => {})
    const keptIndex =
      captureIndex !== undefined &&
      // Without commits, an index is only worth keeping once a capture ran out of time.
      (headExists || options.indexOnly || previousTree !== undefined) &&
      (await link(tempIndexPath, keptIndexPath).then(
        () => true,
        () => false
      ))
    const commitOid = options.indexOnly
      ? null
      : await commitCheckpointTree({
          target,
          checkpointRef,
          tree: treeOid,
          parent: headExists ? (head ?? 'HEAD') : undefined,
          lfsFilters,
          unopenedFolders,
          env: commitEnv
        })
    if (await stale) {
      throw new StaleCaptureIndexError()
    }
    await publishPrivateGitObjects(privateObjects, sharedObjects, target.signal, options.mayStore)
    if (commitOid !== null) {
      await runCheckpointGit(target, ['update-ref', checkpointRef, commitOid])
    }
    const saved =
      captureIndex !== undefined &&
      keptIndex &&
      (await saveCaptureIndex({ ...captureIndex, indexFile: keptIndexPath, tree: treeOid }))
    if (options.indexOnly && !saved) {
      throw new Error('checkpoint index could not be kept')
    }
    await capturePopulatedSubmodules(rawTarget, checkpointRef, topLevel, options)
    return commitOid === null ? null : { commitOid, gitCommonDir }
  } catch (error) {
    // Running out of time or space says nothing about the kept index; any other failure may come from it.
    if (claimed && !target.signal?.aborted && !(error instanceof CheckpointDiskSpaceError)) {
      await dropCaptureIndex(claimed).catch(() => {})
    }
    throw error
  } finally {
    // Snapshot pending exits before the removal so a child exiting mid-rm still triggers a retry.
    const exits = [...pendingChildExits]
    const removed = await removeCaptureScratch(scratch)
    releaseCaptureScratch(scratch, removed, exits)
  }
}

/** Null when `indexOnly` published no checkpoint. */
async function captureWorkingTree(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: CaptureOptions
): Promise<CaptureGitCheckpointResult | null> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (wslDistro) {
    const captured = await captureWslCheckpoint(target, checkpointRef, wslDistro)
    await capturePopulatedSubmodules(target, checkpointRef, undefined, options)
    return captured
  }
  const cleanHead = options.look?.differsFromHead
    ? null
    : await (options.look?.clean ?? resolveCleanHead(target, options.look?.config))
  if (cleanHead !== null) {
    const commitOid = options.indexOnly
      ? null
      : await captureHeadCheckpoint(target, checkpointRef, cleanHead)
    const gitCommonDir = await resolveLocalGitCommonDir(target.cwd)
    await capturePopulatedSubmodules(target, checkpointRef, undefined, options)
    return commitOid === null ? null : { commitOid, gitCommonDir }
  }
  try {
    return await captureOnce(target, checkpointRef, false, options)
  } catch (error) {
    if (error instanceof StaleCaptureIndexError) {
      return captureOnce(target, checkpointRef, true, { ...options, look: undefined })
    }
    throw error
  }
}

/** Snapshot the working tree to a hidden Git ref without mutating the user's index or HEAD. */
export async function captureGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: Pick<CaptureOptions, 'look'> = {}
): Promise<CaptureGitCheckpointResult> {
  const captured = await captureWorkingTree(target, checkpointRef, options)
  if (!captured) {
    throw new Error('checkpoint capture published no commit')
  }
  return captured
}

/** Stage the working tree without a time-critical budget, so the next capture only re-checks file stats. */
export async function warmGitCheckpointIndex(
  target: CheckpointGitTarget,
  checkpointRef: string,
  mayStore: (bytes: number) => boolean
): Promise<void> {
  const pass = { ...target, privateIndexOnly: true, terminationBarrier: true }
  await captureWorkingTree(pass, checkpointRef, { indexOnly: true, mayStore })
}
