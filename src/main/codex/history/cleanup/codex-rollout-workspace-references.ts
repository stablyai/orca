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
  const forks = createCodexRolloutForkLinks()
  const seen = new Set<string>()
  const targetThreadIds = new Set<string>()
  const incompleteReasons = new Set<CodexForkIndexIncompleteReason>()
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
      incompleteReasons.add('readError')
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
      let names: string[]
      try {
        // Names-only listing avoids per-entry lstat fan-out on unrelated archived rollouts.
        names = await readdir(archivedDir)
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          complete = false
          incompleteReasons.add('readError')
        }
        continue
      }
      for (const name of names) {
        signal?.throwIfAborted()
        const threadId = codexRolloutThreadId(name)
        const rolloutId = codexPhysicalRolloutId(name)
        if (!threadId || !rolloutId || !targetThreadIds.has(threadId) || seen.has(rolloutId)) {
          continue
        }
        const entryPath = join(archivedDir, name)
        const siblingPath = name.endsWith('.zst') ? entryPath.slice(0, -4) : `${entryPath}.zst`
        let resolvedPath: string | null = null
        let disappeared = false
        for (const candidate of [entryPath, siblingPath]) {
          try {
            if ((await lstat(candidate)).isFile()) {
              resolvedPath = candidate
              disappeared = false
            } else if (candidate === entryPath) {
              disappeared = false
            }
            break
          } catch (error) {
            if (isDefinitiveAbsence(error)) {
              disappeared = true
              continue
            }
            complete = false
            incompleteReasons.add('readError')
            disappeared = false
            break
          }
        }
        if (disappeared) {
          complete = false
          incompleteReasons.add('archiveRestoredDuringScan')
          continue
        }
        if (!resolvedPath) {
          continue
        }
        const header = await readRolloutHeader(resolvedPath, signal)
        if (header.kind === 'error') {
          complete = false
          incompleteReasons.add('readError')
        } else if (header.kind === 'unfinished') {
          if (names.includes(`${name}.zst`) || !(await isStaleEmptyRollout(resolvedPath))) {
            complete = false
            incompleteReasons.add('archiveRestoredDuringScan')
          }
        } else {
          seen.add(rolloutId)
          forks.link(rolloutId, header.base, header.attachedTo, threadId)
        }
      }
    }
  }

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
