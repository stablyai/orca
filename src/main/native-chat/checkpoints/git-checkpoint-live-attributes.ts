import { lstat } from 'node:fs/promises'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { assertParentContainedInRoot } from './git-checkpoint-file-identity'
import {
  disableLfsFilterConfigArgs,
  isCaseVariantGitAttributesPath,
  isGitAttributesPath
} from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

function ancestorGitAttributesPaths(cwdPrefix: string): string[] {
  const paths = ['.gitattributes']
  let slash = cwdPrefix.indexOf('/')
  while (slash !== -1) {
    paths.push(`${cwdPrefix.slice(0, slash + 1)}.gitattributes`)
    slash = cwdPrefix.indexOf('/', slash + 1)
  }
  return paths
}

function canonicalGitAttributesIndexPath(relPath: string): string {
  return relPath.replace(/(^|\/)\.gitattributes$/i, '$1.gitattributes')
}

function isAbsentFsError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function isOutsideRootError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith('Path escapes workspace root:') ||
      error.message.startsWith('Parent directory outside workspace root:'))
  )
}

async function statIfPresent(hostPath: string) {
  try {
    return await lstat(hostPath, { bigint: true })
  } catch (error) {
    if (isAbsentFsError(error)) {
      return null
    }
    throw error
  }
}

/** True for `.gitattributes`, or a case-variant (e.g. `.GitAttributes`) only when both names share the same inode on a case-insensitive filesystem. */
export async function isEffectiveGitAttributesPath(
  baseDir: string,
  relPath: string,
  wslDistro: string | undefined
): Promise<boolean> {
  if (isGitAttributesPath(relPath)) {
    return true
  }
  if (!isCaseVariantGitAttributesPath(relPath)) {
    return false
  }
  const indexPath = canonicalGitAttributesIndexPath(relPath)
  const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
  const canonicalResolved = resolveContainedHostTarget(baseDir, indexPath, wslDistro)
  if (!resolved || !canonicalResolved) {
    return false
  }
  const [info, canonicalInfo] = await Promise.all([
    statIfPresent(resolved.hostPath),
    statIfPresent(canonicalResolved.hostPath)
  ])
  return Boolean(
    info && canonicalInfo && info.dev === canonicalInfo.dev && info.ino === canonicalInfo.ino
  )
}

export type LiveGitAttributesTracker = {
  getEnv: () => NodeJS.ProcessEnv | undefined
  syncPathsFromTop: (attrPathsFromTop: readonly string[]) => Promise<void>
}

/** Lazily snapshot live `.gitattributes` into a private scratch index so later clean passes preserve live LFS rules even after restore/clean removes them. */
export function createLiveGitAttributesTracker(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
  cwdPrefix: string
  wslDistro: string | undefined
  longPaths: readonly string[]
  lfsFilters: readonly string[]
  commitOid: string
  hasTracked: boolean
  sparseCheckout: boolean
  indexPath: string
}): LiveGitAttributesTracker {
  let initialized = false
  const env = buildCheckpointEnv({ GIT_INDEX_FILE: input.indexPath })
  const synced = new Set<string>()
  const syncedIndexPaths = new Set<string>()
  const indexArgs = [...CHECKPOINT_INDEX_CONFIG, ...disableLfsFilterConfigArgs(input.lfsFilters)]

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
    if (input.lfsFilters.length === 0 || attrPathsFromTop.length === 0) {
      return
    }
    const candidates = initialized
      ? attrPathsFromTop
      : [...ancestorGitAttributesPaths(input.cwdPrefix), ...attrPathsFromTop]
    const pending: string[] = []
    for (const relPath of candidates) {
      if (!isCaseVariantGitAttributesPath(relPath) || synced.has(relPath)) {
        continue
      }
      synced.add(relPath)
      pending.push(relPath)
    }
    if (!initialized) {
      initialized = true
      if (input.hasTracked) {
        const readTreeArgs = input.sparseCheckout
          ? [
              ...indexArgs,
              '-c',
              'index.sparse=true',
              '-c',
              'advice.sparseIndexExpanded=false',
              'read-tree',
              '--reset',
              input.commitOid
            ]
          : [...indexArgs, 'read-tree', input.commitOid]
        await runCheckpointGit(input.topTarget, readTreeArgs, { env, terminationBarrier: true })
      }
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
          if (isOutsideRootError(error) || isAbsentFsError(error)) {
            isRegularFile = false
          } else {
            throw error
          }
        }
      }
      if (isRegularFile) {
        stageByIndexPath.set(indexPath, { relPath, indexPath })
      } else {
        removeAttrs.add(indexPath)
      }
    }
    if (removeAttrs.size > 0 && input.hasTracked) {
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
        await runCheckpointGit(
          input.topTarget,
          [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
          { env, stdin: `${entries.join('\0')}\0`, terminationBarrier: true }
        )
      }
    }
  }
  return { getEnv: () => (initialized ? env : undefined), syncPathsFromTop }
}
