import { copyFile, rm, stat, utimes } from 'node:fs/promises'
import { gitStreamStdout } from '../../../git/command-runner/git-stream-stdout'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
  checkpointWslDistro,
  NO_UNTRACKED_CACHE,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { isGitAutocrlfActive, lastGitConfigValue } from './git-checkpoint-capture-config'
import { disableLfsFilterConfigArgs, listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { hasFlaggedIndexEntries } from './git-checkpoint-repo-probe'
import { commitCheckpointTree } from './git-checkpoint-tree'
import { listUnopenedFolders } from './git-checkpoint-unread-files'

const FLAGGED_INDEX_ENTRIES_MAX_BYTES = 1024 * 1024

export type CleanHeadCapture = {
  head: string
  lfsFilters: string[]
  unopenedFolders: string[]
}

/** HEAD commit and configured LFS filters when the working tree matches HEAD with zero modifications, untracked, or flagged entries. */
export async function resolveCleanHead(
  target: CheckpointGitTarget
): Promise<CleanHeadCapture | null> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const config = await runCheckpointGit(
    target,
    [
      'config',
      '--null',
      '--get-regexp',
      '^(core\\.autocrlf|filter\\..*\\.(clean|process|smudge))$'
    ],
    { allowNonZeroExit: true }
  )
  // Under active core.autocrlf, HEAD stores LF while disk may hold CRLF; skip the HEAD^{tree} shortcut so raw bytes match restore.
  if (isGitAutocrlfActive(lastGitConfigValue(config.stdout, 'core.autocrlf'))) {
    return null
  }
  const lfsFilters = listLfsFilterNames(config.stdout)
  let head: string | null = null
  let dirty = false
  let buffer = ''
  let unopenedFolders: string[] = []
  const env = buildCheckpointEnv({ GIT_OPTIONAL_LOCKS: '0' })
  try {
    const { stderr } = await gitStreamStdout(
      [
        '-c',
        'core.fsmonitor=false',
        ...NO_UNTRACKED_CACHE,
        ...disableLfsFilterConfigArgs(lfsFilters),
        'status',
        '--porcelain=v2',
        '--branch',
        '--untracked-files=normal',
        '--ignore-submodules=none'
      ],
      {
        cwd: target.cwd,
        ...(wslDistro ? { wslDistro } : {}),
        ...(target.signal ? { signal: target.signal } : {}),
        ...(target.timeoutMs !== undefined ? { timeoutMs: target.timeoutMs } : {}),
        env,
        admissionTier: target.admissionTier ?? 'interactive',
        terminationBarrier: target.terminationBarrier,
        onStdout: (chunk) => {
          buffer += chunk
          let nl = buffer.indexOf('\n')
          while (nl !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, '')
            buffer = buffer.slice(nl + 1)
            if (line.length > 0) {
              if (!line.startsWith('# ')) {
                dirty = true
                return true
              }
              if (line.startsWith('# branch.oid ')) {
                head = line.slice(13)
              }
            }
            nl = buffer.indexOf('\n')
          }
          return undefined
        }
      }
    )
    if (!dirty) {
      unopenedFolders = await listUnopenedFolders({
        target,
        env,
        gitArgs: CHECKPOINT_INDEX_CONFIG,
        stderr
      })
    }
  } catch {
    return null
  }
  const tail = buffer.replace(/\r$/, '')
  if (dirty || (tail.length > 0 && !tail.startsWith('# '))) {
    return null
  }
  if (!head && tail.startsWith('# branch.oid ')) {
    head = tail.slice(13)
  }
  if (!head || !/^[0-9a-f]{40,64}$/.test(head)) {
    return null
  }
  return (await hasFlaggedIndexEntries(target)) ? null : { head, lfsFilters, unopenedFolders }
}

/** Snapshot a clean repository directly from HEAD^{tree} without staging any files. */
export async function captureHeadCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  { head, lfsFilters, unopenedFolders }: CleanHeadCapture
): Promise<string> {
  const commitOid = await commitCheckpointTree({
    target,
    checkpointRef,
    tree: `${head}^{tree}`,
    parent: head,
    lfsFilters,
    unopenedFolders,
    env: buildCheckpointEnv(CHECKPOINT_IDENTITY_ENV)
  })
  await runCheckpointGit(target, ['update-ref', checkpointRef, commitOid])
  return commitOid
}

/** Seed a temporary capture index from the user's index while preserving racy-git mtime and clearing flags. */
async function seedFromUserIndex(input: {
  target: CheckpointGitTarget
  indexPath: string | undefined
  tempIndexPath: string
  sparseCheckout: boolean
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
}): Promise<boolean> {
  try {
    const userIndexPath =
      input.indexPath ??
      (
        await runCheckpointGit(input.target, [
          'rev-parse',
          '--path-format=absolute',
          '--git-path',
          'index'
        ])
      ).stdout.trim()
    if (!userIndexPath || userIndexPath.startsWith('--path-format')) {
      return false
    }
    const info = await stat(userIndexPath)
    const indexTime = Math.floor((info.mtimeMs - 1) / 1000)
    if (indexTime <= 0) {
      return false
    }
    // A rejected claim can leave a link to the kept index here, and copying would overwrite that file.
    await rm(input.tempIndexPath, { force: true })
    await copyFile(userIndexPath, input.tempIndexPath)
    await runCheckpointGit(
      input.target,
      [
        ...CHECKPOINT_INDEX_CONFIG,
        ...disableLfsFilterConfigArgs(input.lfsFilters),
        'read-tree',
        '--reset',
        'HEAD'
      ],
      { env: input.env }
    )
    await utimes(input.tempIndexPath, indexTime, indexTime)
    let fallback = false
    let flaggedBytes = 0
    const flagged: string[] = []
    const skipped: string[] = []
    let buffer = ''
    await gitStreamStdout(
      [...CHECKPOINT_INDEX_CONFIG, 'ls-files', '--full-name', '--sparse', '--stage', '-v', '-z'],
      {
        cwd: input.target.cwd,
        env: input.env,
        ...(input.target.signal ? { signal: input.target.signal } : {}),
        ...(input.target.timeoutMs !== undefined ? { timeoutMs: input.target.timeoutMs } : {}),
        admissionTier: input.target.admissionTier ?? 'interactive',
        terminationBarrier: input.target.terminationBarrier,
        onStdout: (chunk) => {
          buffer += chunk
          let nul = buffer.indexOf('\0')
          while (nul !== -1 && !fallback) {
            const record = buffer.slice(0, nul)
            buffer = buffer.slice(nul + 1)
            const tag = record.charCodeAt(0)
            if (tag === 115 && input.sparseCheckout) {
              fallback = true
              return true
            }
            const collect =
              tag === 83 && input.sparseCheckout
                ? 'skipped'
                : (tag >= 97 && tag <= 122) || tag === 83
                  ? 'flagged'
                  : undefined
            if (collect) {
              const entry = record.slice(2)
              if (entry.includes('\uFFFD')) {
                fallback = true
                return true
              }
              if (collect === 'flagged') {
                flaggedBytes += entry.length
                if (flaggedBytes > FLAGGED_INDEX_ENTRIES_MAX_BYTES) {
                  fallback = true
                  return true
                }
                flagged.push(entry)
              } else if (!entry.endsWith('/')) {
                skipped.push(entry)
              }
            }
            nul = buffer.indexOf('\0')
          }
          return fallback ? true : undefined
        }
      }
    )
    if (fallback) {
      return false
    }
    if (skipped.length > 0) {
      const paths = skipped.map((entry) => entry.slice(entry.indexOf('\t') + 1))
      const stdin = `${paths.join('\0')}\0`
      const rules = await runCheckpointGit(
        input.target,
        [...CHECKPOINT_INDEX_CONFIG, 'sparse-checkout', 'check-rules', '-z'],
        { stdin, env: input.env, maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536) }
      )
      const selected = new Set(rules.stdout.split('\0'))
      skipped.forEach((entry, index) => {
        if (selected.has(paths[index]!)) {
          flagged.push(entry)
        }
      })
    }
    if (flagged.length > 0) {
      if (flagged.some((entry) => entry.startsWith('160000 '))) {
        return false
      }
      await runCheckpointGit(
        input.target,
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
        { stdin: `${flagged.join('\0')}\0`, env: input.env }
      )
      await utimes(input.tempIndexPath, indexTime, indexTime)
    }
    return true
  } catch {
    return false
  }
}

async function seedFromHead(input: {
  target: CheckpointGitTarget
  sparseCheckout: boolean
  lfsStorageConfig: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
}): Promise<void> {
  await runCheckpointGit(
    input.target,
    [
      ...CHECKPOINT_INDEX_CONFIG,
      ...input.lfsStorageConfig,
      ...disableLfsFilterConfigArgs(input.lfsFilters),
      ...(input.sparseCheckout
        ? ['-c', 'index.sparse=true', 'read-tree', '--reset', 'HEAD']
        : ['read-tree', 'HEAD'])
    ],
    { env: input.env }
  )
}

/** Seed the capture index from the user's index, or from HEAD when that one cannot be reused. */
export async function seedCaptureIndex(
  input: Parameters<typeof seedFromUserIndex>[0] &
    Parameters<typeof seedFromHead>[0] & { autocrlfActive: boolean }
): Promise<void> {
  // Skip copying the user's index when core.autocrlf is active: its cached stat entries point to LF blobs while disk may hold CRLF.
  if (!input.autocrlfActive && (await seedFromUserIndex(input))) {
    return
  }
  await rm(input.tempIndexPath, { force: true }).catch(() => {})
  await seedFromHead(input)
}
