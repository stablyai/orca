import { lstat, realpath, rm, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references'
import { isOutsideProtectedRoots, type ProtectedRoot } from './codex-rollout-protected-roots'
import { isEmptyLegacyCopyName } from './codex-rollout-legacy-copy-names'
import type { RolloutName } from './codex-rollout-names'
import type { RolloutUnlinkBlock, RolloutWaitKey } from './codex-rollout-unlink-guard'

/** One name as found: what it reads (a link's target), and enough to tell if it changed. */
export type NameState = {
  name: RolloutName
  path: string
  isHardLink: boolean
  /** dev:ino of the file it reads; null for a dangling link. */
  content: string | null
  entryVersion: string
  version: string
  size: number
  nlink: bigint
}

/** Null when absent; throws when it can't be proven absent, is no file, or leaves its home. */
export async function readName(name: RolloutName): Promise<NameState | null> {
  let entry
  try {
    entry = await lstat(name.path, { bigint: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  if (!entry.isFile() && !entry.isSymbolicLink()) {
    throw new Error(`Not a rollout file: ${name.path}`)
  }
  // A dated folder linked elsewhere puts the name outside this home.
  const [realFolder, realRoot] = await Promise.all([
    realpath(dirname(name.path)),
    realpath(name.root)
  ])
  if (!isPathInsideOrEqual(realRoot, realFolder)) {
    throw new Error(`Rollout outside its Codex home: ${name.path}`)
  }
  const target = entry.isSymbolicLink()
    ? await stat(name.path, { bigint: true }).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
    : entry
  return {
    name,
    path: name.path,
    isHardLink: entry.isFile(),
    // Some filesystems report inode 0 for every file: those names are checked one by one.
    content: target
      ? target.ino === 0n
        ? `path:${name.path}`
        : `${target.dev}:${target.ino}`
      : null,
    entryVersion: [entry.ino, entry.size, entry.mtimeNs].join(':'),
    version: [
      entry.ino,
      entry.size,
      entry.mtimeNs,
      target?.ino,
      target?.size,
      target?.mtimeNs
    ].join(':'),
    size: Number(target?.size ?? 0n),
    nlink: entry.nlink
  }
}

export async function readNames(names: readonly RolloutName[]): Promise<NameState[]> {
  const states: NameState[] = []
  for (const name of names) {
    const state = await readName(name)
    if (state) {
      states.push(state)
    }
  }
  return states
}

/** Space returns only when a file's last link goes, so each file counts once and only then. */
export function freedBytesOf(removed: readonly NameState[]): number {
  const linksByContent = new Map<string, { state: NameState; removed: number }>()
  for (const state of removed) {
    if (state.isHardLink && state.content) {
      const tally = linksByContent.get(state.content) ?? { state, removed: 0 }
      tally.removed += 1
      linksByContent.set(state.content, tally)
    }
  }
  let bytes = 0
  for (const { state, removed: count } of linksByContent.values()) {
    if (BigInt(count) >= state.nlink) {
      bytes += state.size
    }
  }
  return bytes
}

export async function removeRolloutName(
  path: string,
  protectedRoots: readonly ProtectedRoot[],
  verifyUnchanged?: () => Promise<boolean>,
  signal?: AbortSignal
): Promise<'removed' | 'absent' | 'protected' | 'forkIndexIncomplete'> {
  try {
    if (!(await isOutsideProtectedRoots(path, protectedRoots))) {
      return 'protected'
    }
    // Settings, writer locks and path checks can yield after the worker last checked forks.
    if (verifyUnchanged && !(await verifyUnchanged())) {
      return 'forkIndexIncomplete'
    }
    signal?.throwIfAborted()
    await unlink(path)
    return 'removed'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
}

export async function finalizeDeletedRollout(args: {
  names: readonly RolloutName[]
  stem: string
  rolloutId: string
  threadId: string | null
  protectedRoots: readonly ProtectedRoot[]
  references: CodexRolloutHistoryReferences | null
  released: RolloutWaitKey[]
  releaseSpawn?: boolean
}): Promise<void> {
  if ((await readNames(args.names)).length === 0) {
    const f = await args.references?.forget(args.rolloutId, args.threadId)
    if (args.releaseSpawn !== false && args.threadId && args.rolloutId === args.threadId) {
      args.released.push(`spawn:${args.threadId}`)
    }
    if (f?.base) {
      args.released.push(`rollout:${f.base}`)
    }
    if (f?.attachedParent) {
      args.released.push(`attached:${f.attachedParent}`)
    }
  }
  const marker = join(
    resolveOrcaManagedCodexHomePath(),
    '.orca-session-copies',
    `${args.stem}.json`
  )
  await removeRolloutCopyMarker(marker, args.protectedRoots).catch(() => undefined)
}

export async function removeRolloutCopyMarker(
  path: string,
  protectedRoots: readonly ProtectedRoot[]
): Promise<void> {
  if (await isOutsideProtectedRoots(path, protectedRoots)) {
    await rm(path, { force: true })
  }
}

export async function checkFoundRolloutNamesEligible(
  found: readonly NameState[],
  shouldDeletePath: (filePath: string) => Promise<boolean>
): Promise<'eligible' | 'ineligible' | 'empty'> {
  const checked = new Set<string>()
  for (const state of found) {
    if (
      state.content === null ||
      checked.has(state.content) ||
      isEmptyLegacyCopyName(state.path, state.size)
    ) {
      continue
    }
    checked.add(state.content)
    if (!(await shouldDeletePath(state.path))) {
      return 'ineligible'
    }
  }
  return checked.size > 0 ? 'eligible' : 'empty'
}

export async function unlinkVerifiedRolloutNames(args: {
  found: readonly NameState[]
  versions: ReadonlyMap<string, string>
  reconciledContents?: ReadonlySet<string>
  protectedRoots: readonly ProtectedRoot[]
  isOpen: () => Promise<boolean>
  beforeUnlink?: () => Promise<RolloutUnlinkBlock | null>
  verifyUnchanged?: () => Promise<boolean>
  signal?: AbortSignal
  onRemoved?: (state: NameState) => void
}): Promise<{
  removed: NameState[]
  outcome: 'ok' | 'changedMidCheck' | 'openInCodex' | 'protected' | RolloutUnlinkBlock
}> {
  const removed: NameState[] = []
  let sawProtected = false
  // Links first: removing a link's target first would read as the link having changed.
  const order = [...args.found].sort((a, b) => Number(a.isHardLink) - Number(b.isHardLink))
  for (const original of order) {
    const { name } = original
    const blocked = await args.beforeUnlink?.()
    if (blocked) {
      return { removed, outcome: blocked }
    }
    const state = await readName(name)
    if (!state) {
      continue
    }
    const targetReconciled =
      !original.isHardLink &&
      original.content !== null &&
      args.reconciledContents?.has(original.content) === true
    if (
      targetReconciled
        ? state.content !== null || state.entryVersion !== original.entryVersion
        : state.version !== args.versions.get(name.path)
    ) {
      return { removed, outcome: 'changedMidCheck' }
    }
    if (await args.isOpen()) {
      return { removed, outcome: 'openInCodex' }
    }
    const status = await removeRolloutName(
      state.path,
      args.protectedRoots,
      args.verifyUnchanged,
      args.signal
    )
    if (status === 'removed') {
      removed.push(state)
      args.onRemoved?.(state)
    } else if (status === 'protected') {
      sawProtected = true
    } else if (status === 'forkIndexIncomplete') {
      return { removed, outcome: status }
    }
  }
  return {
    removed,
    outcome: removed.length === 0 && sawProtected ? 'protected' : 'ok'
  }
}
