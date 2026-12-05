import { randomUUID } from 'node:crypto'
import { link, mkdtemp, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  gitConfigEnv,
  quoteGitAlternatePath,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  isWorkspaceIgnored,
  readCaptureConfig,
  resolveCaptureRepository,
  resolveHeadCommit,
  resolveLocalGitCommonDir,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'
import { listPopulatedSubmodules } from './git-checkpoint-restore-inspect'
import { isGitAutocrlfActive } from './git-checkpoint-capture-config'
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
import { publishPrivateGitObjects, publishPrivateLfsObjects } from './git-checkpoint-objects'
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
    await captureGitCheckpoint({ ...target, cwd: subCwd }, checkpointRef, {
      ...options,
      includeSubmodules: false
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
  const quotedObjects = quoteGitAlternatePath(sharedObjects)
  const commitEnv = buildCheckpointEnv({
    ...CHECKPOINT_IDENTITY_ENV,
    ...gitConfigEnv(process.env, 'lfs.storage', privateLfs),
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
            env: commitEnv
          })
      if (!reused) {
        await rm(tempIndexPath, { force: true }).catch(() => {})
        await runCheckpointGit(
          target,
          sparseCheckout
            ? [
                ...CHECKPOINT_INDEX_CONFIG,
                '-c',
                'index.sparse=true',
                'read-tree',
                '--reset',
                'HEAD'
              ]
            : [...CHECKPOINT_INDEX_CONFIG, 'read-tree', 'HEAD'],
          { env: commitEnv }
        )
      }
    }
    const stageFiles = async (exclusions: readonly string[]) => {
      await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...longPaths,
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.safecrlf=false',
          'add',
          ...(sparseCheckout ? ['--sparse'] : []),
          workspaceIgnored ? '-u' : '-A',
          '--',
          '.',
          ...exclusions
        ],
        { env: commitEnv }
      )
    }
    try {
      await stageFiles([])
    } catch (error) {
      if (previousTree !== undefined) {
        throw new StaleCaptureIndexError()
      }
      const untracked = await runCheckpointGit(
        target,
        [...longPaths, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.'],
        { env: commitEnv, maxBuffer: WORKSPACE_FILES_MAX_BUFFER }
      )
      const candidates = untracked.stdout.split('\0').filter((entry) => entry.endsWith('/'))
      if (candidates.length > CHECKPOINT_RECOVERY_MAX_CANDIDATES) {
        throw error
      }
      const exclusions: string[] = []
      for (const entry of candidates) {
        const nestedCwd = path.join(target.cwd, entry)
        try {
          await stat(path.join(nestedCwd, '.git'))
          const nestedHead = await resolveHeadCommit({ cwd: nestedCwd, signal: target.signal })
          if (!nestedHead) {
            exclusions.push(`:(exclude,literal)${entry}`)
          }
        } catch {
          // Not an embedded repo.
        }
      }
      if (exclusions.length === 0) {
        throw error
      }
      await stageFiles(exclusions)
    }
    const treeOid = (
      await runCheckpointGit(target, [...CHECKPOINT_INDEX_CONFIG, 'write-tree'], { env: commitEnv })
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
        [
          'commit-tree',
          treeOid,
          ...(headExists ? ['-p', head ?? 'HEAD'] : []),
          '-m',
          `orca checkpoint ref=${checkpointRef}`
        ],
        { env: commitEnv }
      )
    ).stdout.trim()
    if (!commitOid) {
      throw new Error('git commit-tree returned an empty commit oid')
    }
    await publishPrivateLfsObjects({ target, gitCommonDir, privateLfs, token })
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
    const commitOid = await captureHeadCheckpoint(target, checkpointRef, cleanHead)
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
