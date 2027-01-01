import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { codexRolloutThreadId } from './codex-rollout-names'
import { readRolloutHeader, type RolloutHistoryMode } from './codex-rollout-history-base-header'
import { createCodexRolloutForkLinks } from './codex-rollout-fork-links'
import { isStaleEmptyRollout } from './codex-rollout-folder-relists'
import type {
  CodexForkIndexIncompleteReason,
  CodexRolloutHistoryReferences
} from './codex-rollout-history-references-contract'

export type RolloutTarget = { agent: AiVaultAgent; filePath: string }

export type CodexRolloutDeleteKeptCounts = {
  invalidStem: number
  openInCodex: number
  noWriterLocks: number
  forkIndexIncomplete: number
  emptyPlainWithCompressedSibling: number
  archiveRestoredDuringScan: number
  forkReferenced: number
  attachedChild: number
  ineligible: number
  changedMidCheck: number
  stillAllowedFalse: number
  protectedRoot: number
  unreadable: number
  spawnedChild: number
  codexReconciliationSkipped: number
}

export function createCodexRolloutDeleteKeptCounts(): CodexRolloutDeleteKeptCounts {
  return {
    invalidStem: 0,
    openInCodex: 0,
    noWriterLocks: 0,
    forkIndexIncomplete: 0,
    emptyPlainWithCompressedSibling: 0,
    archiveRestoredDuringScan: 0,
    forkReferenced: 0,
    attachedChild: 0,
    ineligible: 0,
    changedMidCheck: 0,
    stillAllowedFalse: 0,
    protectedRoot: 0,
    unreadable: 0,
    spawnedChild: 0,
    codexReconciliationSkipped: 0
  }
}

type WorkspaceForkIndex = {
  complete: boolean
  hasNonLegacyTarget: boolean
  readonly forks: ReturnType<typeof createCodexRolloutForkLinks>
  readonly seen: Set<string>
  readonly targetThreadIds: Set<string>
  readonly incompleteReasons: Set<CodexForkIndexIncompleteReason>
  readonly historyModes: Map<string, RolloutHistoryMode>
  readonly signal: AbortSignal | undefined
}

function markIncomplete(index: WorkspaceForkIndex, reason: CodexForkIndexIncompleteReason): void {
  index.complete = false
  index.incompleteReasons.add(reason)
}

async function indexTarget(index: WorkspaceForkIndex, target: RolloutTarget): Promise<void> {
  const rolloutId = codexPhysicalRolloutId(target.filePath)
  const threadId = codexRolloutThreadId(target.filePath)
  if (threadId) {
    index.targetThreadIds.add(threadId)
  }
  const header = await readRolloutHeader(target.filePath, index.signal)
  if (header.kind === 'error') {
    markIncomplete(index, 'readError')
    index.hasNonLegacyTarget = true
  } else if (rolloutId && header.kind === 'settled') {
    index.historyModes.set(rolloutId, header.historyMode)
    if (header.historyMode !== 'legacy') {
      index.hasNonLegacyTarget = true
    }
    index.seen.add(rolloutId)
    index.forks.link(rolloutId, header.base, header.attachedTo, threadId)
  } else if (rolloutId) {
    index.hasNonLegacyTarget = true
  }
}

/** The listed file, or its `.zst`/plain twin when Codex swapped the two since the listing. */
async function findArchivedForm(
  entryPath: string
): Promise<{ path: string } | { unreadable: CodexForkIndexIncompleteReason } | null> {
  const siblingPath = entryPath.endsWith('.zst') ? entryPath.slice(0, -4) : `${entryPath}.zst`
  for (const candidate of [entryPath, siblingPath]) {
    try {
      if ((await lstat(candidate)).isFile()) {
        return { path: candidate }
      }
      return candidate === entryPath ? null : { unreadable: 'archiveRestoredDuringScan' }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return { unreadable: 'readError' }
      }
    }
  }
  return { unreadable: 'archiveRestoredDuringScan' }
}

async function indexArchivedRevert(
  index: WorkspaceForkIndex,
  archivedDir: string,
  names: readonly string[],
  sibling: { name: string; rolloutId: string; threadId: string }
): Promise<void> {
  const { name, rolloutId, threadId } = sibling
  const form = await findArchivedForm(join(archivedDir, name))
  if (!form) {
    return
  }
  if ('unreadable' in form) {
    markIncomplete(index, form.unreadable)
    return
  }
  const header = await readRolloutHeader(form.path, index.signal)
  if (header.kind === 'error') {
    markIncomplete(index, 'readError')
  } else if (header.kind === 'unfinished') {
    if (names.includes(`${name}.zst`) || !(await isStaleEmptyRollout(form.path))) {
      markIncomplete(index, 'archiveRestoredDuringScan')
    }
  } else {
    index.seen.add(rolloutId)
    index.forks.link(rolloutId, header.base, header.attachedTo, threadId)
  }
}

/** Links the archived rollouts of `home` that belong to one of the targets' threads. */
async function indexArchivedReverts(index: WorkspaceForkIndex, home: string): Promise<void> {
  const { seen, signal, targetThreadIds } = index
  const archivedDir = join(home, 'archived_sessions')
  let names: string[]
  try {
    // Names-only listing avoids per-entry lstat fan-out on unrelated archived rollouts.
    names = await readdir(archivedDir)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      markIncomplete(index, 'readError')
    }
    return
  }
  for (const name of names) {
    signal?.throwIfAborted()
    const threadId = codexRolloutThreadId(name)
    const rolloutId = codexPhysicalRolloutId(name)
    if (!threadId || !rolloutId || !targetThreadIds.has(threadId) || seen.has(rolloutId)) {
      continue
    }
    await indexArchivedRevert(index, archivedDir, names, { name, rolloutId, threadId })
  }
}

/**
 * Workspace-local fork index: reads only the target workspace's rollouts and same-thread archived
 * revert siblings by filename, never walking unrelated sessions.
 */
async function buildWorkspaceLocalReferences(
  targets: readonly RolloutTarget[],
  homes: readonly string[],
  historyModes: Map<string, RolloutHistoryMode>,
  signal?: AbortSignal
): Promise<CodexRolloutHistoryReferences> {
  const index: WorkspaceForkIndex = {
    complete: true,
    hasNonLegacyTarget: false,
    forks: createCodexRolloutForkLinks(),
    seen: new Set<string>(),
    targetThreadIds: new Set<string>(),
    incompleteReasons: new Set<CodexForkIndexIncompleteReason>(),
    historyModes,
    signal
  }
  for (const target of targets) {
    signal?.throwIfAborted()
    await indexTarget(index, target)
  }
  if (index.hasNonLegacyTarget && index.targetThreadIds.size > 0) {
    for (const home of homes) {
      await indexArchivedReverts(index, home)
    }
  }

  const { complete, forks, incompleteReasons } = index
  return {
    scan: async () => complete,
    getIncompleteReasons: async () => [...incompleteReasons],
    isReferenced: async (rolloutId) => forks.isReferenced(rolloutId),
    hasAttachedChild: async (threadId) => forks.hasAttachedChild(threadId),
    forget: async (rolloutId, threadId) => forks.forget(rolloutId, threadId),
    save: async () => undefined
  }
}

/**
 * Checks whether all targets are explicitly `history_mode: 'legacy'` (which cannot be fork
 * ancestors); stops at the first paginated/unspecified target to avoid redundant reads.
 */
async function allTargetsAreExplicitlyLegacy(
  targets: readonly RolloutTarget[],
  historyModes: Map<string, RolloutHistoryMode>,
  signal?: AbortSignal
): Promise<boolean> {
  if (targets.length === 0) {
    return true
  }
  for (const target of targets) {
    signal?.throwIfAborted()
    const rolloutId = codexPhysicalRolloutId(target.filePath)
    if (!rolloutId) {
      return false
    }
    const header = await readRolloutHeader(target.filePath, signal)
    if (header.kind !== 'settled' || header.historyMode !== 'legacy') {
      if (header.kind === 'settled') {
        historyModes.set(rolloutId, header.historyMode)
      }
      return false
    }
    historyModes.set(rolloutId, 'legacy')
  }
  return true
}

export async function resolveCodexSweepReferences(args: {
  referenceScope: 'workspace' | 'backfill'
  targets: readonly RolloutTarget[]
  homes: readonly string[]
  imported: readonly string[]
  historyModes: Map<string, RolloutHistoryMode>
  sweepReferences?: CodexRolloutHistoryReferences
  isOpen: (homeList: readonly string[], filePath: string) => Promise<boolean>
  createBackfillReferences: () => CodexRolloutHistoryReferences
  signal?: AbortSignal
}): Promise<{
  references: CodexRolloutHistoryReferences | null
  ownedReferences: CodexRolloutHistoryReferences | null
}> {
  if (args.referenceScope === 'workspace') {
    return {
      references: await buildWorkspaceLocalReferences(
        args.targets,
        args.homes,
        args.historyModes,
        args.signal
      ),
      ownedReferences: null
    }
  }
  // When a shared worker client owns the backfill scan, keep all header reads off Electron main.
  if (
    !args.sweepReferences &&
    (await allTargetsAreExplicitlyLegacy(args.targets, args.historyModes, args.signal))
  ) {
    return { references: null, ownedReferences: null }
  }
  const ownedReferences = args.sweepReferences ? null : args.createBackfillReferences()
  const references = args.sweepReferences ?? ownedReferences
  if (args.homes.length > 0 && references) {
    for (const target of args.targets) {
      if (!(await args.isOpen(args.homes, target.filePath))) {
        await references.scan(args.homes, args.imported)
        break
      }
    }
  }
  return { references, ownedReferences }
}
