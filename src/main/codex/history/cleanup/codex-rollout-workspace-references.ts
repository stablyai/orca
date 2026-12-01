import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { codexRolloutThreadId } from './codex-rollout-names'
import { readRolloutHeader, type RolloutHistoryMode } from './codex-rollout-history-base-header'
import { createCodexRolloutForkLinks } from './codex-rollout-fork-links'
import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references'
import { createRolloutDirectoryFreshness } from './codex-rollout-directory-freshness'

export type RolloutTarget = { agent: AiVaultAgent; filePath: string }

export type CodexRolloutDeleteKeptCounts = {
  invalidStem: number
  openInCodex: number
  forkIndexIncomplete: number
  forkReferenced: number
  attachedChild: number
  ineligible: number
  changedMidCheck: number
  stillAllowedFalse: number
  protectedRoot: number
  unreadable: number
}

export function createCodexRolloutDeleteKeptCounts(): CodexRolloutDeleteKeptCounts {
  return {
    invalidStem: 0,
    openInCodex: 0,
    forkIndexIncomplete: 0,
    forkReferenced: 0,
    attachedChild: 0,
    ineligible: 0,
    changedMidCheck: 0,
    stillAllowedFalse: 0,
    protectedRoot: 0,
    unreadable: 0
  }
}

/**
 * Workspace-local fork index: reads only the target workspace's rollouts and same-thread archived
 * revert siblings by filename, never walking unrelated sessions.
 */
export async function buildWorkspaceLocalReferences(
  targets: readonly RolloutTarget[],
  homes: readonly string[],
  historyModes: Map<string, RolloutHistoryMode>,
  signal?: AbortSignal
): Promise<CodexRolloutHistoryReferences> {
  const forks = createCodexRolloutForkLinks()
  const seen = new Set<string>()
  const listedIds = new Set<string>()
  const freshness = createRolloutDirectoryFreshness()
  const targetThreadIds = new Set<string>()
  let hasNonLegacyTarget = false

  let complete = true
  for (const target of targets) {
    signal?.throwIfAborted()
    const rolloutId = codexPhysicalRolloutId(target.filePath)
    const threadId = codexRolloutThreadId(target.filePath)
    if (threadId) {
      targetThreadIds.add(threadId)
    }
    const header = await readRolloutHeader(target.filePath, signal)
    if (header.kind === 'error') {
      complete = false
      hasNonLegacyTarget = true
    } else if (rolloutId && header.kind === 'settled') {
      historyModes.set(rolloutId, header.historyMode)
      if (header.historyMode !== 'legacy') {
        hasNonLegacyTarget = true
      }
      seen.add(rolloutId)
      forks.link(rolloutId, header.base, header.attachedTo, threadId)
    } else if (rolloutId) {
      hasNonLegacyTarget = true
    }
  }

  if (hasNonLegacyTarget && targetThreadIds.size > 0) {
    for (const home of homes) {
      const archivedDir = join(home, 'archived_sessions')
      let dirStat
      let entries
      try {
        dirStat = await stat(archivedDir, { bigint: true })
        entries = await readdir(archivedDir, { withFileTypes: true })
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          freshness.recordAbsent(archivedDir)
        } else {
          complete = false
        }
        continue
      }
      const realArchivedDir = await realpath(archivedDir).catch(() => archivedDir)
      freshness.recordAlias(archivedDir, realArchivedDir)
      freshness.recordWalked(realArchivedDir, 'archived', dirStat, entries.length)
      for (const entry of entries) {
        signal?.throwIfAborted()
        if (!entry.isFile()) {
          continue
        }
        const threadId = codexRolloutThreadId(entry.name)
        const rolloutId = codexPhysicalRolloutId(entry.name)
        if (rolloutId) {
          listedIds.add(rolloutId)
        }
        if (!threadId || !rolloutId || !targetThreadIds.has(threadId) || seen.has(rolloutId)) {
          continue
        }
        const header = await readRolloutHeader(join(archivedDir, entry.name), signal)
        if (header.kind === 'error') {
          complete = false
        } else if (header.kind === 'settled') {
          seen.add(rolloutId)
          forks.link(rolloutId, header.base, header.attachedTo, threadId)
        }
      }
    }
  }

  return {
    scan: async () => complete,
    isReferenced: async (rolloutId) => forks.isReferenced(rolloutId),
    hasAttachedChild: async (threadId) => forks.hasAttachedChild(threadId),
    isParentSafeToDelete: (homeList, targetFilePath) =>
      hasNonLegacyTarget && targetThreadIds.size > 0
        ? freshness.isSafeForCandidate(homeList, targetFilePath, listedIds, {
            includeSessions: false,
            signal
          })
        : Promise.resolve(true),
    noteUnlinked: (dirPath) => freshness.noteUnlinked(dirPath),
    forget: async (rolloutId, threadId) => forks.forget(rolloutId, threadId),
    save: async () => undefined
  }
}

/**
 * Checks whether all targets are explicitly `history_mode: 'legacy'` (which cannot be fork
 * ancestors); stops at the first paginated/unspecified target to avoid redundant reads.
 */
export async function allTargetsAreExplicitlyLegacy(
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
        await references.scan(args.homes)
        break
      }
    }
  }
  return { references, ownedReferences }
}
