import {
  canonicalGitAttributesIndexPath,
  statIfPresent,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import {
  prepareCheckpointCoreAttributesArgs,
  snapshotLiveCoreAttributes,
  type CheckpointCoreAttributesResult
} from './git-checkpoint-core-attributes'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { assertParentContainedInRoot } from './git-checkpoint-file-identity'
import {
  isCaseVariantGitAttributesPath,
  readLiveIndexGitAttributes
} from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
export { isEffectiveGitAttributesPath } from './git-checkpoint-attributes-guard'

function ancestorGitAttributesPaths(cwdPrefix: string): string[] {
  const paths = ['.gitattributes']
  let slash = cwdPrefix.indexOf('/')
  while (slash !== -1) {
    paths.push(`${cwdPrefix.slice(0, slash + 1)}.gitattributes`)
    slash = cwdPrefix.indexOf('/', slash + 1)
  }
  return paths
}

function isOutsideRootError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith('Path escapes workspace root:') ||
      error.message.startsWith('Parent directory outside workspace root:'))
  )
}

export type LiveGitAttributesTracker = {
  seedFromLiveIndex: (options?: { enableLfs?: boolean }) => Promise<void>
  getEnv: () => NodeJS.ProcessEnv | undefined
  getGitArgs: () => readonly string[]
  getCheckpointCoreAttributes: (commitOid: string) => Promise<CheckpointCoreAttributesResult>
  hasCoreAttributesSnapshot: () => boolean
  getPolicyFiles: () => readonly string[]
  getWorktreeRoot: () => WorktreeRootBounds | null
  syncPathsFromTop: (attrPathsFromTop: readonly string[]) => Promise<void>
}

/** Snapshot pre-restore `.gitattributes` (worktree overriding live index) and `core.attributesFile` before restore mutates disk. */
export function createLiveGitAttributesTracker(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
  cwdPrefix: string
  wslDistro: string | undefined
  localCommonDir: string | null
  longPaths: readonly string[]
  lfsFilters: readonly string[]
  indexPath: string
  coreAttrsPath: string
  checkpointCoreAttrsPath: string
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
}): LiveGitAttributesTracker {
  let lfsEnabled = input.lfsFilters.length > 0
  let seededLiveIndex = false
  let initialized = false
  let ancestorsSynced = false
  let hasCoreAttrsSnapshot = false
  let coreAttrsEntrySegments: string[] | null = null
  let coreAttrsInExtraWorktree = false
  let policyFiles: string[] = []
  let worktreeRoot: WorktreeRootBounds | null = null
  const env = buildCheckpointEnv({ GIT_INDEX_FILE: input.indexPath })
  const synced = new Set<string>()
  const syncedIndexPaths = new Set<string>()
  const seededIndexPaths = new Set<string>()

  const hashAttrFiles = async (
    stageAttrs: readonly { relPath: string; indexPath: string }[]
  ): Promise<string[]> => {
    const batchable = stageAttrs.filter((attr) => !/[\r\n"\\]/.test(attr.relPath))
    const singletons = stageAttrs.filter((attr) => /[\r\n"\\]/.test(attr.relPath))
    const entries: string[] = []
    if (batchable.length > 0) {
      const hashed = await runCheckpointGit(
        input.topTarget,
        [
          ...input.longPaths,
          '-c',
          'core.autocrlf=false',
          'hash-object',
          '-w',
          '--no-filters',
          '--stdin-paths'
        ],
        {
          env,
          stdin: `${batchable.map((attr) => attr.relPath).join('\n')}\n`,
          maxBuffer: Math.max(batchable.length * 80, 65_536),
          terminationBarrier: true
        }
      )
      const oids = hashed.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
      if (oids.length !== batchable.length) {
        throw new Error('Could not hash live .gitattributes files during checkpoint restore.')
      }
      for (let i = 0; i < batchable.length; i++) {
        entries.push(`100644 ${oids[i]!}\t${batchable[i]!.indexPath}`)
      }
    }
    for (const attr of singletons) {
      const hashed = await runCheckpointGit(
        input.topTarget,
        [
          ...input.longPaths,
          '-c',
          'core.autocrlf=false',
          'hash-object',
          '-w',
          '--no-filters',
          '--',
          attr.relPath
        ],
        { env, terminationBarrier: true }
      )
      const oid = hashed.stdout.trim()
      if (!oid) {
        throw new Error(`Could not hash live .gitattributes file during restore: ${attr.relPath}`)
      }
      entries.push(`100644 ${oid}\t${attr.indexPath}`)
    }
    return entries
  }

  const syncPathsFromTop = async (attrPathsFromTop: readonly string[]): Promise<void> => {
    if (!lfsEnabled || attrPathsFromTop.length === 0) {
      return
    }
    const candidates = ancestorsSynced
      ? attrPathsFromTop
      : [...ancestorGitAttributesPaths(input.cwdPrefix), ...attrPathsFromTop]
    ancestorsSynced = true
    const pending: string[] = []
    for (const relPath of candidates) {
      if (!isCaseVariantGitAttributesPath(relPath) || synced.has(relPath)) {
        continue
      }
      synced.add(relPath)
      pending.push(relPath)
    }
    if (pending.length === 0) {
      return
    }
    const stageByIndexPath = new Map<string, { relPath: string; indexPath: string }>()
    const removeAttrs = new Set<string>()
    for (const relPath of pending) {
      const indexPath = canonicalGitAttributesIndexPath(relPath)
      if (syncedIndexPaths.has(indexPath)) {
        continue
      }
      const resolved = resolveContainedHostTarget(input.topLevel, relPath, input.wslDistro)
      if (!resolved) {
        throw new Error(`Cannot inspect .gitattributes path outside workspace: ${relPath}`)
      }
      const info = await statIfPresent(resolved.hostPath)
      if (relPath !== indexPath) {
        // Case-variant names (e.g. `.GitAttributes`) only act as `.gitattributes` on case-insensitive filesystems where both names share one inode.
        const canonicalResolved = resolveContainedHostTarget(
          input.topLevel,
          indexPath,
          input.wslDistro
        )
        const canonicalInfo = canonicalResolved
          ? await statIfPresent(canonicalResolved.hostPath)
          : null
        if (
          !info ||
          !canonicalInfo ||
          info.dev !== canonicalInfo.dev ||
          info.ino !== canonicalInfo.ino
        ) {
          continue
        }
      }
      syncedIndexPaths.add(indexPath)
      let isRegularFile = Boolean(info?.isFile())
      if (isRegularFile) {
        try {
          await assertParentContainedInRoot(resolved.hostBaseDir, resolved.hostPath)
        } catch (error) {
          if (isOutsideRootError(error) || isDefinitiveAbsence(error)) {
            isRegularFile = false
          } else {
            throw error
          }
        }
      }
      if (isRegularFile) {
        stageByIndexPath.set(indexPath, { relPath, indexPath })
      } else if (info?.isDirectory() && seededIndexPaths.has(indexPath)) {
        // Git does not fall back to the index when `.gitattributes` on disk is a directory.
        removeAttrs.add(indexPath)
      }
    }
    if (removeAttrs.size > 0) {
      await runCheckpointGit(
        input.topTarget,
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '--force-remove', '-z', '--stdin'],
        { env, stdin: `${[...removeAttrs].join('\0')}\0`, terminationBarrier: true }
      )
    }
    const stageAttrs = [...stageByIndexPath.values()]
    if (stageAttrs.length > 0) {
      const entries = await hashAttrFiles(stageAttrs)
      if (entries.length > 0) {
        initialized = true
        await runCheckpointGit(
          input.topTarget,
          [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
          { env, stdin: `${entries.join('\0')}\0`, terminationBarrier: true }
        )
      }
    }
  }

  const seedFromLiveIndex = async (options?: { enableLfs?: boolean }): Promise<void> => {
    lfsEnabled ||= Boolean(options?.enableLfs)
    if (seededLiveIndex || !lfsEnabled) {
      return
    }
    seededLiveIndex = true
    const coreAttrs = await snapshotLiveCoreAttributes({
      topTarget: input.topTarget,
      topLevel: input.topLevel,
      wslDistro: input.wslDistro,
      localCommonDir: input.localCommonDir,
      coreAttrsPath: input.coreAttrsPath,
      extraWorktreeRoots: input.extraWorktreeRoots
    })
    hasCoreAttrsSnapshot = coreAttrs.hasSnapshot
    coreAttrsEntrySegments = coreAttrs.entrySegments
    coreAttrsInExtraWorktree = coreAttrs.inExtraWorktree
    policyFiles = coreAttrs.policyFiles
    worktreeRoot = coreAttrs.worktreeRoot
    const ancestors = ancestorGitAttributesPaths(input.cwdPrefix)
    const { indexInfoRecords, attrPaths } = await readLiveIndexGitAttributes(
      input.topTarget,
      input.cwdPrefix,
      new Set(ancestors),
      input.longPaths
    )
    if (indexInfoRecords.length > 0) {
      initialized = true
      for (const relPath of attrPaths) {
        seededIndexPaths.add(relPath)
      }
      await runCheckpointGit(
        input.topTarget,
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
        { env, stdin: `${indexInfoRecords.join('\0')}\0`, terminationBarrier: true }
      )
      await syncPathsFromTop([...ancestors, ...attrPaths])
    } else if (hasCoreAttrsSnapshot) {
      initialized = true
      await syncPathsFromTop(ancestors)
    }
  }

  const getGitArgs = (): readonly string[] =>
    hasCoreAttrsSnapshot
      ? ['-c', `core.attributesFile=${input.coreAttrsPath}`]
      : coreAttrsEntrySegments !== null || coreAttrsInExtraWorktree
        ? ['-c', 'core.attributesFile=']
        : []

  const getCheckpointCoreAttributes = (
    commitOid: string
  ): Promise<CheckpointCoreAttributesResult> =>
    !lfsEnabled
      ? Promise.resolve({ gitArgs: [], exemptPaths: new Set() })
      : prepareCheckpointCoreAttributesArgs({
          topTarget: input.topTarget,
          commitOid,
          coreAttrsEntrySegments,
          worktreeRoot,
          extraWorktreeRoots: input.extraWorktreeRoots,
          inExtraWorktree: coreAttrsInExtraWorktree,
          longPaths: input.longPaths,
          wslDistro: input.wslDistro,
          checkpointCoreAttrsPath: input.checkpointCoreAttrsPath,
          liveAttrsGitArgs: getGitArgs()
        })

  return {
    seedFromLiveIndex,
    getEnv: () => (initialized ? env : undefined),
    getGitArgs,
    getCheckpointCoreAttributes,
    hasCoreAttributesSnapshot: () => hasCoreAttrsSnapshot,
    getPolicyFiles: () => policyFiles,
    getWorktreeRoot: () => worktreeRoot,
    syncPathsFromTop
  }
}
