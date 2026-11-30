import { stat } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'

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
  onMissing?: () => void
): Promise<string> {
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

export async function gitCommonFileSignature(path: string): Promise<string | null> {
  try {
    const value = await stat(path)
    return value.isFile() ? `${statSignature(value)}:${value.size}` : null
  } catch {
    return null
  }
}

export async function snapshotStatusRefSignatures(
  paths: ReadonlySet<string>
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>()
  await forEachWithConcurrency([...paths], BACKGROUND_WORKTREE_FS_CONCURRENCY, async (path) => {
    const signature = await gitCommonFileSignature(path)
    if (signature !== null) {
      signatures.set(path, signature)
    }
  })
  return signatures
}

export async function snapshotPrimaryCheckoutSignatures(
  commonDirPath: string
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>()
  await Promise.all(
    PRIMARY_CHECKOUT_METADATA_FILES.map(async (name) => {
      const signature = await gitCommonFileSignature(join(commonDirPath, name))
      if (signature !== null) {
        signatures.set(name, signature)
      }
    })
  )
  return signatures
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
  previous: GitCommonEntrySnapshot
): Promise<{
  changed: boolean
  gitdirSignature: string | null
  headLogSignature?: string | null
}> {
  const gitdirSignature = await gitCommonFileSignature(joinLeaf(entryPath, GITDIR_FILE))
  if (gitdirSignature !== (previous.structuralSignatures.get(GITDIR_FILE) ?? null)) {
    return { changed: true, gitdirSignature }
  }
  const headLogSignature = await gitCommonFileSignature(joinLeaf(entryPath, HEAD_LOG_FILE))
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
  onDirGateMiss?: () => void
): Promise<GitCommonEntrySnapshot> {
  return withBackgroundWorktreeFsSlot(
    () =>
      snapshotGitCommonEntryInSlot(
        entryPath,
        previous,
        forceFullScan,
        statInPlaceLeaves,
        onDirGateMiss
      ),
    // entryPath is `<commonDir>/worktrees/<entryName>`; scope to `<commonDir>` to match all other producers.
    {
      priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
      scopeKey: dirname(dirname(entryPath))
    }
  )
}

async function snapshotGitCommonEntryInSlot(
  entryPath: string,
  previous: GitCommonEntrySnapshot | undefined,
  forceFullScan: boolean,
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void
): Promise<GitCommonEntrySnapshot> {
  // Run stats sequentially inside the caller's semaphore slot so each slot consumes at most 1 libuv thread
  // and missing/changed entries avoid redundant leaf probes.
  const nextDirSignature = await gitCommonDirectorySignature(entryPath)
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
    const probe = await probeInPlaceLeaves(entryPath, previous)
    if (!probe.changed) {
      return previous
    }
    probedGitdir = probe.gitdirSignature
    probedHeadLog = probe.headLogSignature
  }
  const headLogSignature =
    probedHeadLog !== undefined
      ? probedHeadLog
      : await gitCommonFileSignature(joinLeaf(entryPath, HEAD_LOG_FILE))
  const indexSignature = await gitCommonFileSignature(joinLeaf(entryPath, INDEX_FILE))
  const headSignature = await gitCommonFileSignature(joinLeaf(entryPath, HEAD_FILE))
  const gitdirSignature =
    probedGitdir !== undefined
      ? probedGitdir
      : await gitCommonFileSignature(joinLeaf(entryPath, GITDIR_FILE))
  const lockedSignature = await gitCommonFileSignature(joinLeaf(entryPath, LOCKED_FILE))
  const configWorktreeSignature = await gitCommonFileSignature(
    joinLeaf(entryPath, CONFIG_WORKTREE_FILE)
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
    (await gitCommonDirectorySignature(entryPath)) === nextDirSignature
  ) {
    onDirGateMiss()
  }
  return next
}
