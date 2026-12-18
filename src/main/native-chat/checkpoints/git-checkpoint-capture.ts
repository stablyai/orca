import { randomUUID } from 'node:crypto'
import { link, mkdtemp, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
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
import { listPopulatedSubmodules, scopedSubmodules } from './git-checkpoint-restore-inspect'
import { CHECKPOINT_DIRECTORY_SUFFIX } from './rewind-checkpoint-schema'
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
import { disableLfsFilterConfigArgs, listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { stageCheckpointFilesLfsSafe } from './git-checkpoint-lfs-stage'
import { publishPrivateGitObjects } from './git-checkpoint-objects'
import { sweepStaleCheckpointScratch } from './git-checkpoint-scratch-sweep'
import { captureHeadCheckpoint, resolveCleanHead, seedFromUserIndex } from './git-checkpoint-seed'
import { captureWslCheckpoint } from './git-checkpoint-wsl-capture'

const WORKSPACE_FILES_MAX_BUFFER = 16 * 1024 * 1024
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 128

export type CaptureGitCheckpointOptions = {
  includeSubmodules?: boolean
}

export type CaptureGitCheckpointResult = {
  commitOid: string
  gitCommonDir: string | null
}

async function capturePopulatedSubmodules(
  target: CheckpointGitTarget,
  checkpointRef: string,
  topLevel: string | undefined,
  options: CaptureGitCheckpointOptions
): Promise<void> {
  if (options.includeSubmodules === false) {
    return
  }
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const scoped = CHECKPOINT_DIRECTORY_SUFFIX.test(checkpointRef)
  if (!wslDistro && !scoped) {
    const modulesRoot = topLevel ?? (await resolveLocalGitTopLevel(target.cwd)) ?? target.cwd
    try {
      await stat(path.join(modulesRoot, '.gitmodules'))
    } catch {
      return
    }
  }
  const submodules = scoped
    ? await scopedSubmodules(target, checkpointRef)
    : await listPopulatedSubmodules(target)
  for (const subCwd of submodules) {
    await captureGitCheckpoint({ ...target, cwd: subCwd }, checkpointRef, {
      includeSubmodules: scoped
    })
  }
}

async function captureOnce(
  target: CheckpointGitTarget,
  checkpointRef: string,
  rebuildIndex: boolean,
  options: CaptureGitCheckpointOptions
): Promise<CaptureGitCheckpointResult> {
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
        const readTreeArgs = sparseCheckout
          ? [
              ...CHECKPOINT_INDEX_CONFIG,
              ...lfsStorageConfig,
              ...disableLfsFilterConfigArgs(lfsFilters),
              '-c',
              'index.sparse=true',
              'read-tree',
              '--reset',
              'HEAD'
            ]
          : [
              ...CHECKPOINT_INDEX_CONFIG,
              ...lfsStorageConfig,
              ...disableLfsFilterConfigArgs(lfsFilters),
              'read-tree',
              'HEAD'
            ]
        await runCheckpointGit(target, readTreeArgs, { env: commitEnv })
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
    const treeOid = (
      await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...lfsStorageConfig,
          ...disableLfsFilterConfigArgs(lfsFilters),
          'write-tree'
        ],
        { env: commitEnv }
      )
    ).stdout.trim()
    if (!treeOid) {
      throw new Error('git write-tree returned an empty tree oid')
    }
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

/** Snapshot the working tree to a hidden Git ref without mutating the user's index or HEAD. */
export async function captureGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: CaptureGitCheckpointOptions = {}
): Promise<CaptureGitCheckpointResult> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (wslDistro) {
    const captured = await captureWslCheckpoint(target, checkpointRef, wslDistro)
    await capturePopulatedSubmodules(target, checkpointRef, undefined, options)
    return captured
  }
  const cleanHead = await resolveCleanHead(target)
  if (cleanHead !== null) {
    const commitOid = await captureHeadCheckpoint(
      target,
      checkpointRef,
      cleanHead.head,
      cleanHead.lfsFilters
    )
    const gitCommonDir = await resolveLocalGitCommonDir(target.cwd)
    await capturePopulatedSubmodules(target, checkpointRef, undefined, options)
    return { commitOid, gitCommonDir }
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
