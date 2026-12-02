import { join } from 'node:path'
import { invalidateDeletedAiVaultSessionPaths } from '../../../ai-vault/deletion/host-session-delete'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { codexRolloutThreadId, rolloutNames, rolloutStem } from './codex-rollout-names'
import {
  checkFoundRolloutNamesEligible,
  freedBytesOf,
  readNames,
  removeRolloutCopyMarker,
  unlinkVerifiedRolloutNames,
  type NameState
} from './codex-rollout-name-states'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import { legacyCopyAsideNames } from './codex-rollout-legacy-copy-names'
import { forgetCodexHistoryDiskUsage } from '../disk-usage/codex-history-disk-usage'
import {
  createCodexWriterLockSession,
  extractCodexLockIds,
  type CodexWriterLockSession
} from './codex-rollout-writer-lock'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import type { RolloutHistoryMode } from './codex-rollout-history-base-header'
import {
  createCodexRolloutHistoryReferences,
  type CodexRolloutHistoryReferences
} from './codex-rollout-history-references'
import { codexRolloutHistoryCachePath } from './codex-rollout-history-references-client'
import { resolveProtectedRoots, type RolloutHomes } from './codex-rollout-protected-roots'
import {
  checkBeforeBackfillUnlink,
  referencedByChild,
  type RolloutWaitKey
} from './codex-rollout-unlink-guard'
import {
  createCodexRolloutDeleteKeptCounts,
  resolveCodexSweepReferences,
  type CodexRolloutDeleteKeptCounts,
  type RolloutTarget
} from './codex-rollout-workspace-references'

export { createCodexRolloutDeleteKeptCounts, type CodexRolloutDeleteKeptCounts, type RolloutTarget }

export type DeleteResult = { deleted: number; failed: number; freedBytes: number }

export type CodexRolloutDeleteOptions = {
  referenceScope?: 'workspace' | 'backfill'
  writerLocks?: CodexWriterLockSession
  kept?: CodexRolloutDeleteKeptCounts
  signal?: AbortSignal
}

type DeleteOutcome = 'done' | { waitOn: RolloutWaitKey }

type DeleteRolloutContext = {
  listHomes: () => Promise<RolloutHomes>
  shouldDelete: (target: RolloutTarget) => Promise<boolean>
  stillAllowed: () => Promise<boolean>
  writerLocks: CodexWriterLockSession
  references: CodexRolloutHistoryReferences | null
  historyModes: ReadonlyMap<string, RolloutHistoryMode>
  result: DeleteResult
  kept: CodexRolloutDeleteKeptCounts
  deletedPaths: string[]
  released: RolloutWaitKey[]
  signal?: AbortSignal
}

async function deleteRollout(
  target: RolloutTarget,
  ctx: DeleteRolloutContext
): Promise<DeleteOutcome> {
  const release = await holdCodexRolloutForDeletion(target.filePath)
  try {
    const listed = await ctx.listHomes()
    const { homes } = listed
    const stem = rolloutStem(homes, target.filePath)
    if (!stem) {
      ctx.kept.invalidStem += 1
      ctx.result.failed += 1
      return 'done'
    }
    if (await ctx.writerLocks.isOpen(homes, stem, ctx.signal)) {
      ctx.kept.openInCodex += 1
      return 'done'
    }
    const names = [
      ...rolloutNames(homes, stem),
      ...legacyCopyAsideNames(resolveOrcaManagedCodexHomePath(), stem)
    ]
    const protectedRoots = await resolveProtectedRoots(listed, stem)
    const rolloutId = codexPhysicalRolloutId(stem)
    const threadId = codexRolloutThreadId(stem)
    if (!rolloutId) {
      ctx.kept.invalidStem += 1
      return 'done'
    }
    const references = ctx.historyModes.get(rolloutId) === 'legacy' ? null : ctx.references
    if (references) {
      if (!(await references.scan(homes))) {
        const reasons = (await references.getIncompleteReasons?.()) ?? []
        if (reasons.includes('emptyPlainWithCompressedSibling')) {
          ctx.kept.emptyPlainWithCompressedSibling += 1
        }
        if (reasons.includes('archiveRestoredDuringScan')) {
          ctx.kept.archiveRestoredDuringScan += 1
        }
        if (reasons.length === 0 || reasons.includes('readError')) {
          ctx.kept.forkIndexIncomplete += 1
        }
        return 'done'
      }
      const waiting = await referencedByChild(references, rolloutId, threadId)
      if (waiting) {
        return waiting
      }
    }
    const found = await readNames(names)
    const eligibility = await checkFoundRolloutNamesEligible(found, (filePath) =>
      ctx.shouldDelete({ agent: 'codex', filePath })
    )
    if (eligibility !== 'eligible') {
      if (eligibility === 'ineligible') {
        ctx.kept.ineligible += 1
      } else if (found.length > 0) {
        ctx.kept.unreadable += 1
      }
      return 'done'
    }
    const current = await readNames(names)
    const versions = new Map(found.map((state) => [state.path, state.version]))
    if (
      current.length !== found.length ||
      current.some((state) => versions.get(state.path) !== state.version)
    ) {
      ctx.kept.changedMidCheck += 1
      return 'done'
    }
    const beforeUnlink = references?.refresh
      ? () => checkBeforeBackfillUnlink(references, homes, rolloutId, threadId, ctx.stillAllowed)
      : undefined
    if (!beforeUnlink && !(await ctx.stillAllowed())) {
      ctx.kept.stillAllowedFalse += 1
      return 'done'
    }
    const removed: NameState[] = []
    let outcome: Awaited<ReturnType<typeof unlinkVerifiedRolloutNames>>['outcome']
    try {
      const unlinked = await unlinkVerifiedRolloutNames({
        found,
        versions,
        protectedRoots,
        isOpen: () => ctx.writerLocks.isOpen(homes, stem, ctx.signal),
        beforeUnlink,
        onRemoved: (state) => {
          removed.push(state)
          ctx.deletedPaths.push(state.path)
        }
      })
      outcome = unlinked.outcome
    } finally {
      ctx.result.freedBytes += freedBytesOf(removed)
    }
    if (typeof outcome === 'object') {
      return outcome
    }
    if (outcome !== 'ok' && outcome !== 'protected') {
      ctx.kept[outcome] += 1
      return 'done'
    }
    if (removed.length === 0) {
      if (outcome === 'protected') {
        ctx.kept.protectedRoot += 1
      }
      return 'done'
    }
    ctx.result.deleted += 1
    if (ctx.references && (await readNames(names)).length === 0) {
      const { base, attachedParent } = await ctx.references.forget(rolloutId, threadId)
      if (base) {
        ctx.released.push(`rollout:${base}`)
      }
      if (attachedParent) {
        ctx.released.push(`attached:${attachedParent}`)
      }
    }
    await removeRolloutCopyMarker(
      join(resolveOrcaManagedCodexHomePath(), '.orca-session-copies', `${stem}.json`),
      protectedRoots
    ).catch(() => undefined)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    console.warn('[workspace-cleanup] Failed to delete Codex rollout:', target.filePath, error)
    ctx.result.failed += 1
  } finally {
    release()
  }
  return 'done'
}

/** Deletes one deleted workspace's Codex rollouts per workspace/thread with zero global walk. */
export function deleteWorkspaceCodexRollouts(
  targets: readonly RolloutTarget[],
  shouldDelete: (target: RolloutTarget) => Promise<boolean>,
  listHomes: () => Promise<RolloutHomes>,
  stillAllowed: () => Promise<boolean> = async () => true,
  options: Omit<CodexRolloutDeleteOptions, 'referenceScope'> = {}
): Promise<DeleteResult> {
  return deleteCodexRolloutsPermanently(targets, shouldDelete, listHomes, undefined, stillAllowed, {
    ...options,
    referenceScope: 'workspace'
  })
}

/** Deletes Codex rollouts across owned homes (`workspace` local check or `backfill` one-shot scan). */
export async function deleteCodexRolloutsPermanently(
  targets: readonly RolloutTarget[],
  shouldDelete: (target: RolloutTarget) => Promise<boolean>,
  listHomes: () => Promise<RolloutHomes>,
  sweepReferences?: CodexRolloutHistoryReferences,
  stillAllowed: () => Promise<boolean> = async () => true,
  options: CodexRolloutDeleteOptions = {}
): Promise<DeleteResult> {
  const result: DeleteResult = { deleted: 0, failed: 0, freedBytes: 0 }
  if (targets.length === 0) {
    return result
  }
  const deletedPaths: string[] = []
  const kept = options.kept ?? createCodexRolloutDeleteKeptCounts()
  const referenceScope = options.referenceScope ?? 'backfill'
  const writerLocks = options.writerLocks ?? createCodexWriterLockSession()
  const historyModes = new Map<string, RolloutHistoryMode>()
  let ownedReferences: CodexRolloutHistoryReferences | null = null

  try {
    const initialHomes: readonly string[] = await listHomes()
      .then(({ homes }) => homes)
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
        return []
      })
    if (initialHomes.length > 0) {
      const sweepIds = targets.flatMap((target) => extractCodexLockIds(target.filePath))
      await writerLocks.prepare(initialHomes, sweepIds, options.signal)
    }
    const resolved = await resolveCodexSweepReferences({
      referenceScope,
      targets,
      homes: initialHomes,
      historyModes,
      sweepReferences,
      isOpen: async (homes, filePath) => {
        const stem = rolloutStem(homes, filePath)
        return !stem || writerLocks.isOpen(homes, stem, options.signal)
      },
      createBackfillReferences: () =>
        createCodexRolloutHistoryReferences(codexRolloutHistoryCachePath(), options.signal),
      signal: options.signal
    })
    ownedReferences = resolved.ownedReferences

    let pending = [...targets]
    const waiting = new Map<RolloutWaitKey, RolloutTarget[]>()
    while (pending.length > 0) {
      const released: RolloutWaitKey[] = []
      const ctx: DeleteRolloutContext = {
        listHomes,
        shouldDelete,
        stillAllowed,
        writerLocks,
        references: resolved.references,
        historyModes,
        result,
        kept,
        deletedPaths,
        released,
        signal: options.signal
      }
      for (const target of pending) {
        const outcome = await deleteRollout(target, ctx)
        if (outcome !== 'done') {
          const list = waiting.get(outcome.waitOn) ?? []
          list.push(target)
          waiting.set(outcome.waitOn, list)
        }
      }
      const next = new Set<RolloutTarget>()
      for (const key of released) {
        for (const target of waiting.get(key) ?? []) {
          next.add(target)
        }
        waiting.delete(key)
      }
      pending = [...next]
    }
    for (const [key, stillWaiting] of waiting) {
      kept[key.startsWith('attached:') ? 'attachedChild' : 'forkReferenced'] += stillWaiting.length
    }
  } finally {
    if (ownedReferences) {
      await ownedReferences.save()
    }
    await invalidateDeletedAiVaultSessionPaths(deletedPaths)
    if (deletedPaths.length > 0) {
      forgetCodexHistoryDiskUsage()
    }
  }
  return result
}
