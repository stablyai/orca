import { stat } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'

const HEAD_FILE = 'HEAD'
const GITDIR_FILE = 'gitdir'
const LOCKED_FILE = 'locked'
const CONFIG_WORKTREE_FILE = 'config.worktree'
const INDEX_FILE = 'index'
const HEAD_LOG_FILE = join('logs', 'HEAD')

function joinLeaf(dir: string, leaf: string): string {
  const len = dir.length
  if (len === 0) {
    return leaf
  }
  const last = dir.charCodeAt(len - 1)
  if (last === 0x2f || (sep === '\\' && last === 0x5c)) {
    return `${dir}${leaf}`
  }
  return `${dir}${sep}${leaf}`
}

function statSignature(value: { mtimeMs: number; ctimeMs: number; ino: number }): string {
  return `${value.mtimeMs}:${value.ctimeMs}:${value.ino}`
}

export async function gitCommonDirectorySignature(
  path: string,
  previousSignature = 'missing',
  onMissing?: () => void,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  try {
    const value = await stat(path)
    return `${statSignature(value)}:${value.size}`
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      onMissing?.()
      return 'missing'
    }
    return previousSignature
  }
}

export async function gitCommonFileSignature(
  path: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  try {
    const value = await stat(path)
    return value.isFile() ? `${statSignature(value)}:${value.size}` : null
  } catch {
    return null
  }
}

export type GitCommonEntrySnapshot = {
  dirSignature: string
  structuralSignatures: Map<string, string>
  indexSignature: string | null
  headLogSignature: string | null
}

// In-place gitdir/reflog writes do not alter entry signatures; slow-cadence callers probe these sequentially
// and return the freshly read signatures so a rescan does not stat the same leaves twice.
async function probeInPlaceLeaves(
  entryPath: string,
  previous: GitCommonEntrySnapshot,
  signal?: AbortSignal
): Promise<{
  changed: boolean
  gitdirSignature: string | null
  headLogSignature?: string | null
}> {
  const gitdirSignature = await gitCommonFileSignature(joinLeaf(entryPath, GITDIR_FILE), signal)
  if (gitdirSignature !== (previous.structuralSignatures.get(GITDIR_FILE) ?? null)) {
    return { changed: true, gitdirSignature }
  }
  const headLogSignature = await gitCommonFileSignature(joinLeaf(entryPath, HEAD_LOG_FILE), signal)
  return {
    changed: headLogSignature !== previous.headLogSignature,
    gitdirSignature,
    headLogSignature
  }
}

// Null can be a transient miss; creation/removal already changes the directory signature.
function gatedLeafRewritten(
  previous: GitCommonEntrySnapshot,
  next: GitCommonEntrySnapshot
): boolean {
  if (
    previous.indexSignature !== null &&
    next.indexSignature !== null &&
    previous.indexSignature !== next.indexSignature
  ) {
    return true
  }
  for (const [name, signature] of next.structuralSignatures) {
    const previousSignature = previous.structuralSignatures.get(name)
    if (
      name !== GITDIR_FILE &&
      previousSignature !== undefined &&
      previousSignature !== signature
    ) {
      return true
    }
  }
  return false
}

export function snapshotGitCommonEntry(
  entryPath: string,
  previous: GitCommonEntrySnapshot | undefined,
  forceFullScan: boolean,
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void,
  signal?: AbortSignal
): Promise<GitCommonEntrySnapshot> {
  return withBackgroundWorktreeFsSlot(
    () =>
      snapshotGitCommonEntryInSlot(
        entryPath,
        previous,
        forceFullScan,
        statInPlaceLeaves,
        onDirGateMiss,
        signal
      ),
    // entryPath is `<commonDir>/worktrees/<entryName>`; scope to `<commonDir>` to match all other producers.
    {
      priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
      scopeKey: dirname(dirname(entryPath)),
      signal,
      boundStallReleases: true
    }
  )
}

async function snapshotGitCommonEntryInSlot(
  entryPath: string,
  previous: GitCommonEntrySnapshot | undefined,
  forceFullScan: boolean,
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void,
  signal?: AbortSignal
): Promise<GitCommonEntrySnapshot> {
  // Run stats sequentially inside the caller's semaphore slot so each slot consumes at most 1 libuv thread
  // and missing/changed entries avoid redundant leaf probes.
  const nextDirSignature = await gitCommonDirectorySignature(
    entryPath,
    undefined,
    undefined,
    signal
  )
  if (nextDirSignature === 'missing') {
    return (
      previous ?? {
        dirSignature: nextDirSignature,
        structuralSignatures: new Map(),
        indexSignature: null,
        headLogSignature: null
      }
    )
  }
  const dirChanged = !previous || forceFullScan || previous.dirSignature !== nextDirSignature
  let probedGitdir: string | null | undefined
  let probedHeadLog: string | null | undefined
  if (!dirChanged) {
    if (!statInPlaceLeaves) {
      return previous
    }
    const probe = await probeInPlaceLeaves(entryPath, previous, signal)
    if (!probe.changed) {
      return previous
    }
    probedGitdir = probe.gitdirSignature
    probedHeadLog = probe.headLogSignature
  }
  const headLogSignature =
    probedHeadLog !== undefined
      ? probedHeadLog
      : await gitCommonFileSignature(joinLeaf(entryPath, HEAD_LOG_FILE), signal)
  const indexSignature = await gitCommonFileSignature(joinLeaf(entryPath, INDEX_FILE), signal)
  const headSignature = await gitCommonFileSignature(joinLeaf(entryPath, HEAD_FILE), signal)
  const gitdirSignature =
    probedGitdir !== undefined
      ? probedGitdir
      : await gitCommonFileSignature(joinLeaf(entryPath, GITDIR_FILE), signal)
  const lockedSignature = await gitCommonFileSignature(joinLeaf(entryPath, LOCKED_FILE), signal)
  const configWorktreeSignature = await gitCommonFileSignature(
    joinLeaf(entryPath, CONFIG_WORKTREE_FILE),
    signal
  )
  const structuralSignatures = new Map<string, string>()
  if (headSignature !== null) {
    structuralSignatures.set(HEAD_FILE, headSignature)
  }
  if (gitdirSignature !== null) {
    structuralSignatures.set(GITDIR_FILE, gitdirSignature)
  }
  if (lockedSignature !== null) {
    structuralSignatures.set(LOCKED_FILE, lockedSignature)
  }
  if (configWorktreeSignature !== null) {
    structuralSignatures.set(CONFIG_WORKTREE_FILE, configWorktreeSignature)
  }
  const next = {
    dirSignature: nextDirSignature,
    structuralSignatures,
    indexSignature,
    headLogSignature
  }
  // Recheck the directory so a racing rename does not falsely prove its signature unreliable.
  if (
    onDirGateMiss &&
    previous &&
    previous.dirSignature === nextDirSignature &&
    gatedLeafRewritten(previous, next) &&
    (await gitCommonDirectorySignature(entryPath, undefined, undefined, signal)) ===
      nextDirSignature
  ) {
    onDirGateMiss()
  }
  return next
}
