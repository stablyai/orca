import { lstat, readlink } from 'node:fs/promises'
import {
  inspectSymlinkChain,
  MAX_SYMLINK_EXPANSIONS,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import {
  assertNotInExtraWorktree,
  buildEscapedHostPath,
  isAbsoluteSymlinkTarget,
  isIgnoredInWorktree,
  lookupCommitTreeEntry,
  lookupCommitTreeEntryCaseInsensitive,
  readCommitSymlinkTarget,
  readRepoIgnoreCase,
  splitRelativeSymlinkTarget,
  type CommitTreeEntry
} from './git-checkpoint-commit-attributes-io'
import {
  copyBoundedCoreAttributes,
  writeCommitAttributesBlob
} from './git-checkpoint-core-attributes-snapshot'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { resolveContainedHostTarget, toHostFsPath } from './git-checkpoint-path-containment'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export type CheckpointCoreAttributesResult = {
  gitArgs: readonly string[]
  exemptPaths: ReadonlySet<string>
}

type CheckpointCoreAttributesInput = {
  topTarget: CheckpointGitTarget
  commitOid: string
  coreAttrsEntrySegments: readonly string[] | null
  worktreeRoot: WorktreeRootBounds | null
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
  inExtraWorktree: boolean
  longPaths: readonly string[]
  wslDistro: string | undefined
  checkpointCoreAttrsPath: string
  liveAttrsGitArgs: readonly string[]
}

/** `resolved` holds the real directories walked so far, `pending` the names still to walk. */
type PathPosition = { resolved: readonly string[]; pending: readonly string[] }

type WalkStep = { next: PathPosition } | { result: CheckpointCoreAttributesResult }

type AttributesWalk = {
  input: CheckpointCoreAttributesInput
  ownRoot: WorktreeRootBounds
  exemptPaths: Set<string>
  missingTreePaths: Set<string>
  /** Links followed in the commit and on disk share one limit. */
  expansions: number
  hostReentries: number
  ignoreCase: boolean | null
}

function fallbackResult(input: CheckpointCoreAttributesInput): CheckpointCoreAttributesResult {
  return {
    gitArgs: input.inExtraWorktree ? input.liveAttrsGitArgs : [],
    exemptPaths: new Set<string>()
  }
}

function hasDotSegment(segments: readonly string[]): boolean {
  return segments.some((segment) => segment === '.' || segment === '..')
}

async function isRepoCaseInsensitive(walk: AttributesWalk): Promise<boolean> {
  walk.ignoreCase ??= await readRepoIgnoreCase(walk.input.topTarget)
  return walk.ignoreCase
}

async function copyHostAttributes(
  { input, exemptPaths }: AttributesWalk,
  hostPath: string
): Promise<WalkStep> {
  const copied = await copyBoundedCoreAttributes(
    hostPath,
    toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro)
  )
  if (!copied) {
    return { result: fallbackResult(input) }
  }
  return {
    result: {
      gitArgs: ['-c', `core.attributesFile=${input.checkpointCoreAttrsPath}`],
      exemptPaths
    }
  }
}

/** Follow a path that leaves the commit tree. Read from disk until it ends or leads back into the worktree. */
async function escapeToHost(walk: AttributesWalk, hostTarget: string): Promise<WalkStep> {
  const { input, ownRoot } = walk
  const chain = await inspectSymlinkChain(hostTarget, input.wslDistro, {
    entryRoot: ownRoot,
    stopAtEntryRoot: true,
    maxExpansions: MAX_SYMLINK_EXPANSIONS - walk.expansions
  })
  walk.expansions += chain.expansions
  assertNotInExtraWorktree(
    ownRoot,
    [ownRoot, ...(input.extraWorktreeRoots ?? [])],
    chain.stoppedAtEntryRoot ? chain.symlinkHops : [...chain.symlinkHops, chain.finalPath]
  )
  if (chain.stoppedAtEntryRoot && chain.entrySegments) {
    walk.hostReentries++
    if (walk.hostReentries > MAX_SYMLINK_EXPANSIONS) {
      throw new Error(
        'Cannot restore checkpoint: too many symbolic links resolving historical core.attributesFile.'
      )
    }
    return { next: { resolved: [], pending: chain.entrySegments } }
  }
  return copyHostAttributes(walk, chain.exists ? chain.finalPath : hostTarget)
}

/** `rest` is the position with the link's own name taken off. */
async function expandSymlinkTarget(
  walk: AttributesWalk,
  rawTarget: string,
  labelPath: string,
  rest: PathPosition
): Promise<WalkStep> {
  const { input, ownRoot } = walk
  walk.expansions++
  if (walk.expansions > MAX_SYMLINK_EXPANSIONS) {
    throw new Error(
      `Cannot restore checkpoint: too many symbolic links resolving historical core.attributesFile "${labelPath}".`
    )
  }
  if (!rawTarget) {
    return { result: fallbackResult(input) }
  }
  if (isAbsoluteSymlinkTarget(rawTarget, input.wslDistro)) {
    return escapeToHost(
      walk,
      buildEscapedHostPath({
        ownRoot,
        wslDistro: input.wslDistro,
        absoluteTarget: rawTarget,
        relativeSegments: rest.pending
      })
    )
  }
  return {
    next: {
      resolved: rest.resolved,
      pending: [...splitRelativeSymlinkTarget(rawTarget, input.wslDistro), ...rest.pending]
    }
  }
}

/** Follow a link or save a file from the commit. A submodule stops the restore, a directory means no attributes file. */
async function stepOntoTreeLeaf(
  walk: AttributesWalk,
  entry: CommitTreeEntry,
  rest: PathPosition
): Promise<WalkStep> {
  const { input, exemptPaths } = walk
  if (entry.mode === '160000') {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile traverses a submodule boundary.'
    )
  }
  if (entry.mode === '120000' && entry.type === 'blob') {
    exemptPaths.add(entry.path)
    const rawTarget = await readCommitSymlinkTarget(input.topTarget, entry, input.wslDistro)
    return expandSymlinkTarget(walk, rawTarget, entry.path, rest)
  }
  const isRegularFile =
    (entry.mode === '100644' || entry.mode === '100755') && entry.type === 'blob'
  if (!isRegularFile || rest.pending.length > 0) {
    return { result: fallbackResult(input) }
  }
  return {
    result: await writeCommitAttributesBlob({
      topTarget: input.topTarget,
      entry,
      wslDistro: input.wslDistro,
      checkpointCoreAttrsPath: input.checkpointCoreAttrsPath,
      exemptPaths
    })
  }
}

/** Stop the restore when check-ignore fails, as it does for an ignored directory swapped for a link. Being ignored or not changes nothing: `.gitignore` may have been edited after capture. */
async function probeIgnoredPath(
  { input }: AttributesWalk,
  stepPath: string,
  pending: readonly string[]
): Promise<void> {
  const ignored = await isIgnoredInWorktree(input.topTarget, stepPath)
  if (!ignored && pending.length > 0) {
    await isIgnoredInWorktree(
      input.topTarget,
      hasDotSegment(pending) ? `${stepPath}/` : [stepPath, ...pending].join('/')
    )
  }
}

/** Step onto a name the commit does not have by looking at the worktree on disk. */
async function stepOntoDiskEntry(
  walk: AttributesWalk,
  segment: string,
  rest: PathPosition
): Promise<WalkStep> {
  const { input, ownRoot } = walk
  const { resolved, pending } = rest
  const stepPath = [...resolved, segment].join('/')
  await probeIgnoredPath(walk, stepPath, pending)
  const hostTarget = resolveContainedHostTarget(ownRoot.realTopLevel, stepPath, input.wslDistro)
  if (!hostTarget) {
    throw new Error(
      `Cannot restore checkpoint: unsafe or out-of-workspace historical core.attributesFile path "${stepPath}".`
    )
  }
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(hostTarget.hostPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { result: fallbackResult(input) }
    }
    throw error
  }
  if (info.isSymbolicLink()) {
    return expandSymlinkTarget(walk, await readlink(hostTarget.hostPath), stepPath, rest)
  }
  if (info.isDirectory()) {
    return pending.length === 0
      ? { result: fallbackResult(input) }
      : { next: { resolved: [...resolved, segment], pending } }
  }
  return pending.length === 0
    ? copyHostAttributes(walk, hostTarget.hostPath)
    : { result: fallbackResult(input) }
}

/** Look up a path in the commit, asking Git only once for a missing one. */
async function findTreeEntry(
  { input, missingTreePaths }: AttributesWalk,
  treePath: string
): Promise<CommitTreeEntry | null> {
  if (missingTreePaths.has(treePath)) {
    return null
  }
  const entry = await lookupCommitTreeEntry(
    input.topTarget,
    input.commitOid,
    input.longPaths,
    treePath
  )
  if (!entry) {
    missingTreePaths.add(treePath)
  }
  return entry
}

async function findTreeEntryByRepoCase(
  walk: AttributesWalk,
  resolved: readonly string[],
  segment: string
): Promise<CommitTreeEntry | null> {
  const { topTarget, commitOid, longPaths } = walk.input
  const exact = await findTreeEntry(walk, [...resolved, segment].join('/'))
  if (exact || !(await isRepoCaseInsensitive(walk))) {
    return exact
  }
  return lookupCommitTreeEntryCaseInsensitive(topTarget, commitOid, longPaths, resolved, segment)
}

/** Try the whole remaining path in one Git call. Null when it has to be walked name by name. */
async function stepWholePath(
  walk: AttributesWalk,
  { resolved, pending }: PathPosition
): Promise<WalkStep | null> {
  const startsInGitDir = resolved.length === 0 && pending[0]?.toLowerCase() === '.git'
  if (startsInGitDir || hasDotSegment(pending)) {
    return null
  }
  const fullPath = [...resolved, ...pending]
  const entry = await findTreeEntry(walk, fullPath.join('/'))
  return entry && stepOntoTreeLeaf(walk, entry, { resolved: fullPath.slice(0, -1), pending: [] })
}

async function stepOneName(
  walk: AttributesWalk,
  { resolved, pending: [segment = '', ...pending] }: PathPosition
): Promise<WalkStep> {
  if (segment === '.') {
    return { next: { resolved, pending } }
  }
  if (segment === '..' && resolved.length > 0) {
    return { next: { resolved: resolved.slice(0, -1), pending } }
  }
  const isGitDir =
    resolved.length === 0 &&
    (segment === '.git' ||
      (segment.toLowerCase() === '.git' && (await isRepoCaseInsensitive(walk))))
  if (segment === '..' || isGitDir) {
    return escapeToHost(
      walk,
      buildEscapedHostPath({
        ownRoot: walk.ownRoot,
        wslDistro: walk.input.wslDistro,
        relativeSegments: [isGitDir ? '.git' : segment, ...pending]
      })
    )
  }
  const rest = { resolved, pending }
  const entry = await findTreeEntryByRepoCase(walk, resolved, segment)
  if (!entry) {
    return stepOntoDiskEntry(walk, segment, rest)
  }
  if (entry.mode === '040000' && entry.type === 'tree') {
    // The entry's own name, which can differ in case from `segment`.
    const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
    return { next: { resolved: [...resolved, name], pending } }
  }
  return stepOntoTreeLeaf(walk, entry, rest)
}

/** Resolve extra `-c core.attributesFile=...` to union into checkpoint-side tracked filtering so reverse transitions cannot overwrite LFS payloads while never loosening live LFS protection. */
export async function prepareCheckpointCoreAttributesArgs(
  input: CheckpointCoreAttributesInput
): Promise<CheckpointCoreAttributesResult> {
  if (!input.coreAttrsEntrySegments || input.coreAttrsEntrySegments.length === 0) {
    return fallbackResult(input)
  }
  if (!input.worktreeRoot) {
    throw new Error(
      'Cannot restore checkpoint: missing worktree root bounds for historical core.attributesFile.'
    )
  }
  const walk: AttributesWalk = {
    input,
    ownRoot: input.worktreeRoot,
    exemptPaths: new Set(),
    missingTreePaths: new Set(),
    expansions: 0,
    hostReentries: 0,
    ignoreCase: null
  }
  let position: PathPosition = { resolved: [], pending: input.coreAttrsEntrySegments }
  while (position.pending.length > 0) {
    const step = (await stepWholePath(walk, position)) ?? (await stepOneName(walk, position))
    if ('result' in step) {
      return step.result
    }
    position = step.next
  }
  return fallbackResult(input)
}
