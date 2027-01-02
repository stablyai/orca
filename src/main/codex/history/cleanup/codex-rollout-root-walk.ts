import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { codexRolloutThreadId } from './codex-rollout-names'
import { readRolloutHeader } from './codex-rollout-history-base-header'
import type { createCodexRolloutForkLinks } from './codex-rollout-fork-links'
import type { CodexForkIndexIncompleteReason } from './codex-rollout-history-references-contract'
import {
  isStaleEmptyRollout,
  isStaleUnfinishedRollout,
  type createCodexRolloutFolderRelists,
  type RolloutDirectoryEntry
} from './codex-rollout-folder-relists'
import type { CodexRolloutHistoryBaseCache } from './codex-rollout-history-base-cache'

/** What every root walk of one sweep reads and adds to. */
export type CodexRolloutIndex = {
  /** Loaded by the first scan. */
  cache: CodexRolloutHistoryBaseCache | undefined
  archiveSnapshotIncomplete: boolean
  readonly seen: Set<string>
  /** The sweep's own links; a root read for them skips rollouts already seen. */
  readonly forks: ReturnType<typeof createCodexRolloutForkLinks>
  readonly incompleteReasons: Set<CodexForkIndexIncompleteReason>
  readonly relists: ReturnType<typeof createCodexRolloutFolderRelists>
  readonly signal: AbortSignal | undefined
  readonly hooks: { onDirectoryListed?: (dir: string) => void } | undefined
}

type RootWalkArgs = {
  rootPath: string
  isArchivedRoot: boolean
  watchedFolders?: ReadonlySet<string>
  /** Entries a re-list already read; the walk then covers only these. */
  refreshedEntries?: RolloutDirectoryEntry[]
  links: ReturnType<typeof createCodexRolloutForkLinks>
}

type RootWalkOutcome = {
  complete: boolean
  topLevelReadFailed: boolean
  linklessTopLevelNames: Set<string>
  incompleteRolloutIds: Set<string>
}

type RootWalk = RootWalkArgs & { index: CodexRolloutIndex; outcome: RootWalkOutcome }

type ListedFolder = {
  dir: string
  entries: RolloutDirectoryEntry[]
  /** Set for a watched folder: stamps it as listed, so a later refresh can skip it. */
  remember: ((names: number) => void) | undefined
}

type UnreadRollout = { name: string; fullPath: string; rolloutId: string; threadId: string | null }

async function listFolder(walk: RootWalk, dir: string): Promise<ListedFolder | null> {
  const { index, outcome, rootPath } = walk
  try {
    const remember = walk.watchedFolders?.has(dir)
      ? await index.relists.beforeWalk(dir, walk.isArchivedRoot)
      : undefined
    const entries = walk.refreshedEntries ?? (await readdir(dir, { withFileTypes: true }))
    return { dir, entries, remember }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      outcome.complete = false
      if (dir === rootPath) {
        outcome.topLevelReadFailed = true
      }
      index.incompleteReasons.add('readError')
    }
    return null
  }
}

function collectFileNames(walk: RootWalk, { dir, entries }: ListedFolder): Set<string> {
  const files = new Set<string>()
  for (const entry of entries) {
    if (entry.isFile()) {
      files.add(entry.name)
    } else if (dir === walk.rootPath) {
      walk.outcome.linklessTopLevelNames.add(entry.name)
    }
  }
  return files
}

/** Queues a folder and links a cached rollout; returns only a rollout whose header is still unread. */
function takeEntry(
  { index, links }: RootWalk,
  dir: string,
  entry: RolloutDirectoryEntry,
  files: ReadonlySet<string>,
  stack: string[]
): UnreadRollout | null {
  const { name } = entry
  const fullPath = join(dir, name)
  if (entry.isDirectory()) {
    stack.push(fullPath)
    return null
  }
  // Skip symlinks and non-regular files so links (including into WSL) are never traversed.
  if (!entry.isFile()) {
    return null
  }
  // Prefer plain `.jsonl` over a `.jsonl.zst` sibling in the same folder.
  if (name.endsWith('.jsonl.zst') && files.has(name.slice(0, -4))) {
    return null
  }
  const rolloutId = codexPhysicalRolloutId(name)
  if (!rolloutId || (index.seen.has(rolloutId) && links === index.forks)) {
    return null
  }
  const threadId = codexRolloutThreadId(name)
  const cached = index.cache!.get(rolloutId)
  if (cached !== undefined) {
    index.seen.add(rolloutId)
    links.link(rolloutId, cached.base, cached.attachedTo, threadId)
    return null
  }
  return { name, fullPath, rolloutId, threadId }
}

function keepForUnreadRollout(
  { index, outcome }: RootWalk,
  rolloutId: string,
  reason: CodexForkIndexIncompleteReason
): void {
  outcome.complete = false
  index.incompleteReasons.add(reason)
  outcome.incompleteRolloutIds.add(rolloutId)
}

/** True when the rollout's header may still be finished, so its folder needs another look. */
async function settleUnfinishedRollout(
  walk: RootWalk,
  folder: ListedFolder,
  { name, fullPath, rolloutId }: UnreadRollout,
  files: ReadonlySet<string>,
  alreadyUnfinished: boolean
): Promise<boolean> {
  const { index, isArchivedRoot, refreshedEntries } = walk
  // Never re-read the compressed copy: keep rollouts when an unfinished plain file sits
  // beside a `.jsonl.zst` sibling that may hold settled fork links.
  if (name.endsWith('.jsonl') && files.has(`${name}.zst`)) {
    keepForUnreadRollout(walk, rolloutId, 'emptyPlainWithCompressedSibling')
  } else if (isArchivedRoot && (await isStaleEmptyRollout(fullPath))) {
    // Track the name, not the id: another copy of this rollout may hold a fork link.
    if (folder.dir === walk.rootPath) {
      walk.outcome.linklessTopLevelNames.add(name)
    }
  } else if (isArchivedRoot) {
    // Archived entries that vanish or are unfinished after readdir may have been restored.
    index.archiveSnapshotIncomplete ||= !refreshedEntries
    keepForUnreadRollout(walk, rolloutId, 'archiveRestoredDuringScan')
  } else if (!alreadyUnfinished && (refreshedEntries || folder.remember)) {
    return !(await isStaleUnfinishedRollout(fullPath))
  }
  return alreadyUnfinished
}

async function indexFolder(walk: RootWalk, folder: ListedFolder, stack: string[]): Promise<void> {
  const { index, links } = walk
  let unfinished = false
  const files = collectFileNames(walk, folder)
  for (const entry of folder.entries) {
    index.signal?.throwIfAborted()
    const rollout = takeEntry(walk, folder.dir, entry, files, stack)
    if (!rollout) {
      continue
    }
    const { rolloutId } = rollout
    const header = await readRolloutHeader(rollout.fullPath, index.signal)
    if (header.kind === 'error') {
      keepForUnreadRollout(walk, rolloutId, 'readError')
    } else if (header.kind === 'unfinished') {
      unfinished = await settleUnfinishedRollout(walk, folder, rollout, files, unfinished)
    } else {
      index.seen.add(rolloutId)
      links.link(rolloutId, header.base, header.attachedTo, rollout.threadId)
      await index.cache!.set(rolloutId, header.base, header.attachedTo)
    }
  }
  // A header can finish without changing its directory stamp.
  if (!unfinished) {
    folder.remember?.(folder.entries.length)
  } else if (walk.refreshedEntries) {
    walk.outcome.complete = false
  }
}

/** Indexes every rollout below one root, depth first. */
export async function walkCodexRolloutRoot(
  index: CodexRolloutIndex,
  args: RootWalkArgs
): Promise<RootWalkOutcome> {
  const outcome: RootWalkOutcome = {
    complete: true,
    topLevelReadFailed: false,
    linklessTopLevelNames: new Set<string>(),
    incompleteRolloutIds: new Set<string>()
  }
  const walk: RootWalk = { ...args, index, outcome }
  const stack: string[] = [args.rootPath]
  while (stack.length > 0) {
    index.signal?.throwIfAborted()
    const folder = await listFolder(walk, stack.pop()!)
    if (folder) {
      index.hooks?.onDirectoryListed?.(folder.dir)
      await indexFolder(walk, folder, stack)
    }
  }
  return outcome
}
