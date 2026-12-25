import { randomUUID } from 'node:crypto'
import { link, mkdtemp, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  quoteGitAlternatePath,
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
  lastGitConfigValue,
  locateCaptureIndex,
  parseGitBool,
  saveCaptureIndex,
  StaleCaptureIndexError
} from './git-checkpoint-capture-index'
import { attributesChangedBetweenTrees } from './git-checkpoint-index-staleness'
import { formatCheckpointCommitMessage } from './git-checkpoint-commit-metadata'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { stageCheckpointFilesLfsSafe } from './git-checkpoint-lfs-stage'
import { publishPrivateGitObjects } from './git-checkpoint-objects'
import { sweepStaleCheckpointScratch } from './git-checkpoint-scratch-sweep'
import {
  captureHeadCheckpoint,
  resolveCleanHead,
  seedFromHead,
  seedFromUserIndex,
  writeCheckpointTree
} from './git-checkpoint-seed'
import { captureWslCheckpoint } from './git-checkpoint-wsl-capture'

const WORKSPACE_FILES_MAX_BUFFER = 16 * 1024 * 1024
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 128

type CaptureOptions = {
  includeSubmodules?: boolean
  /** Keep the staged index and its objects for the next capture, but publish no checkpoint. */
  indexOnly?: boolean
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
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (!wslDistro) {
    const modulesRoot = topLevel ?? (await resolveLocalGitTopLevel(target.cwd)) ?? target.cwd
    try {
      await stat(path.join(modulesRoot, '.gitmodules'))
    } catch {
      return
    }
  }
  const submodules = await listPopulatedSubmodules(target)
  for (const subCwd of submodules) {
    await captureWorkingTree({ ...target, cwd: subCwd }, checkpointRef, {
      ...options,
      includeSubmodules: false
    })
  }
}

async function captureOnce(
  target: CheckpointGitTarget,
  checkpointRef: string,
  rebuildIndex: boolean,
  options: CaptureOptions
): Promise<CaptureGitCheckpointResult | null> {
  const { gitCommonDir, indexPath, topLevel, prefix, headExists, head } =
    await resolveCaptureRepository(target)
  const token = randomUUID()
  const tempIndexPath = path.join(gitCommonDir, `orca-checkpoint-index-${token}`)
  const keptIndexPath = `${tempIndexPath}.keep`
  const sharedObjects = path.join(gitCommonDir, 'objects')
  const privateObjects = await mkdtemp(path.join(sharedObjects, 'tmp_objdir-orca-checkpoint-'))
  const privateLfs = path.join(privateObjects, 'lfs')
  void sweepStaleCheckpointScratch(gitCommonDir)
  const quotedObjects = quoteGitAlternatePath(sharedObjects)
  const lfsStorageConfig = ['-c', `lfs.storage=${privateLfs}`] as const
  const commitEnv = buildCheckpointEnv({
    ...CHECKPOINT_IDENTITY_ENV,
    GIT_INDEX_FILE: tempIndexPath,
    GIT_OBJECT_DIRECTORY: privateObjects,
    GIT_QUARANTINE_PATH: privateObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: quotedObjects.startsWith('"')
      ? quotedObjects
      : `"${quotedObjects}"`
  })
  const longPaths = checkpointLongPathsArgs(target.wslDistro)
  try {
    const config = await readCaptureConfig(target)
    const lfsFilters = listLfsFilterNames(config.stdout)
    const autocrlfActive = isGitAutocrlfActive(lastGitConfigValue(config.stdout, 'core.autocrlf'))
    const sparseValue = lastGitConfigValue(config.stdout, 'core.sparsecheckout')
    let sparseCheckout = sparseValue !== undefined && parseGitBool(sparseValue)
    if (sparseCheckout) {
      const help = await runCheckpointGit(target, ['add', '-h'], { allowNonZeroExit: true })
      sparseCheckout = /--(?:\[no-\])?sparse\b/.test(`${help.stdout}${help.stderr}`)
    }
    const workspaceIgnored = await isWorkspaceIgnored(target, prefix)
    const captureIndex =
      head === undefined || topLevel === undefined || sparseCheckout || workspaceIgnored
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
    const previousTree =
      captureIndex === undefined || rebuildIndex
        ? undefined
        : await claimCaptureIndex({
            target,
            ...captureIndex,
            topLevel: topLevel!,
            prefix,
            head: head!,
            indexFile: tempIndexPath,
            env: commitEnv
          })
    if (headExists && previousTree === undefined) {
      // Skip copying the user's index when core.autocrlf is active: its cached stat entries point to LF blobs while disk may hold CRLF.
      const reused = autocrlfActive
        ? false
        : await seedFromUserIndex({
            target,
            indexPath,
            tempIndexPath,
            sparseCheckout,
            lfsFilters,
            env: commitEnv
          })
      if (!reused) {
        await rm(tempIndexPath, { force: true }).catch(() => {})
        await seedFromHead({ target, sparseCheckout, lfsStorageConfig, lfsFilters, env: commitEnv })
      }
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
        env: commitEnv
      })
    try {
      await stageFiles([])
    } catch (error) {
      if (previousTree !== undefined) {
        throw new StaleCaptureIndexError()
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
      await stageFiles(exclusions)
    }
    const treeOid = await writeCheckpointTree({
      target,
      lfsStorageConfig,
      lfsFilters,
      env: commitEnv
    })
    if (
      previousTree !== undefined &&
      (await attributesChangedBetweenTrees({ target, previousTree, tree: treeOid, env: commitEnv }))
    ) {
      throw new StaleCaptureIndexError()
    }
    const keptIndex =
      captureIndex === undefined
        ? false
        : await link(tempIndexPath, keptIndexPath).then(
            () => true,
            () => false
          )
    if (options.indexOnly) {
      if (!captureIndex || !keptIndex) {
        throw new Error('checkpoint index could not be kept')
      }
      await publishPrivateGitObjects(privateObjects, sharedObjects, target.signal)
      const kept = { ...captureIndex, indexFile: keptIndexPath, tree: treeOid }
      if (!(await saveCaptureIndex(kept))) {
        throw new Error('checkpoint index could not be saved')
      }
      await capturePopulatedSubmodules(target, checkpointRef, topLevel, options)
      return null
    }
    const commitOid = (
      await runCheckpointGit(
        target,
        ['commit-tree', treeOid, ...(headExists ? ['-p', head ?? 'HEAD'] : [])],
        {
          env: commitEnv,
          stdin: `${formatCheckpointCommitMessage(checkpointRef, lfsFilters)}\n`
        }
      )
    ).stdout.trim()
    if (!commitOid) {
      throw new Error('git commit-tree returned an empty commit oid')
    }
    await publishPrivateGitObjects(privateObjects, sharedObjects, target.signal)
    await runCheckpointGit(target, ['update-ref', checkpointRef, commitOid])
    if (captureIndex && keptIndex) {
      await saveCaptureIndex({ ...captureIndex, indexFile: keptIndexPath, tree: treeOid })
    }
    await capturePopulatedSubmodules(target, checkpointRef, topLevel, options)
    return { commitOid, gitCommonDir }
  } finally {
    await Promise.all([
      rm(tempIndexPath, { force: true }).catch(() => {}),
      rm(`${tempIndexPath}.lock`, { force: true }).catch(() => {}),
      rm(keptIndexPath, { force: true }).catch(() => {}),
      rm(privateObjects, { recursive: true, force: true }).catch(() => {})
    ])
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
  const cleanHead = await resolveCleanHead(target)
  if (cleanHead !== null) {
    const commitOid = options.indexOnly
      ? null
      : await captureHeadCheckpoint(target, checkpointRef, cleanHead.head, cleanHead.lfsFilters)
    const gitCommonDir = await resolveLocalGitCommonDir(target.cwd)
    await capturePopulatedSubmodules(target, checkpointRef, undefined, options)
    return commitOid === null ? null : { commitOid, gitCommonDir }
  }
  try {
    return await captureOnce(target, checkpointRef, false, options)
  } catch (error) {
    if (error instanceof StaleCaptureIndexError) {
      return captureOnce(target, checkpointRef, true, options)
    }
    throw error
  }
}

/** Snapshot the working tree to a hidden Git ref without mutating the user's index or HEAD. */
export async function captureGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<CaptureGitCheckpointResult> {
  const captured = await captureWorkingTree(target, checkpointRef, {})
  if (!captured) {
    throw new Error('checkpoint capture published no commit')
  }
  return captured
}

/** Stage the working tree without a time-critical budget, so the next capture only re-checks file stats. */
export async function warmGitCheckpointIndex(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<void> {
  await captureWorkingTree(target, checkpointRef, { indexOnly: true })
}
