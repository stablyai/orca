import { rm } from 'node:fs/promises'
import { posix as pathPosix, win32 as pathWin32 } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  SkillDeletePlan,
  SkillDeletePlanEntry,
  SkillDeleteRequest,
  SkillDeleteResult,
  SkillDeleteResultEntry
} from '../../../shared/skills/deletion/skill-delete-contract'
import {
  nativeSkillPathSemantics,
  skillPathInside
} from '../../../shared/skills/paths/skill-path-containment'
import { groupNestedSkills } from './skill-delete-nested-skills'
import { buildSkillDeletePlan, type ResolvedSkillDeletePlan } from './skill-delete-plan'
import {
  readSkillDeleteJournalOrSetAsideUnparsable,
  readSkillDeleteRecoveryJournal,
  recoverSkillDeleteTransaction,
  removeDeletedSkillState,
  skillDeleteJournalPath,
  writeSkillDeleteJournal,
  type SkillDeleteJournalMove,
  type SkillDeleteJournalV1
} from './skill-delete-recovery'
import {
  planSkillDeleteMoves,
  removeStagedSkillDeleteMoves,
  stageSkillDeleteMoves
} from './skill-delete-staging'
import {
  clearSkillDiscoveryCaches,
  type ResolvedSkillDiscoveryTarget
} from '../discovery/skill-discovery-target'
import {
  acquireSkillInstallLock,
  skillInstallLockPath
} from '../transaction-state/skill-install-lock'
import { readSkillInstallReceipt } from '../transaction-state/skill-install-provenance'
import type { SkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { settleSkillInstallBeforeDelete } from '../install/skill-install-recovery'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { recordSkillDeleteOperation } from '../observability/skill-operation-observability'

export type SkillDeleteServiceInput = {
  request: SkillDeleteRequest
  target: ResolvedSkillDiscoveryTarget
  repos: readonly Repo[]
  providerRootOverrides?: SkillProviderRootOverrides
  filesystem: SkillInstallFilesystem
  /** `<userData>/skill-installs` — the same state root install and remove use. */
  stateDirectory: string
  wslDistro?: string | null
  homeDir?: string
  /** Shared lock default is 5s. */
  lockTimeoutMs?: number
}

export async function previewSkillDeletion(
  input: SkillDeleteServiceInput
): Promise<SkillDeletePlan> {
  return (await buildSkillDeletePlan(input)).plan
}

/** Recompute host-owned plans; isolate each skill with its lock/journal so a failure cannot stop the batch. */
export async function deleteSkills(input: SkillDeleteServiceInput): Promise<SkillDeleteResult> {
  const resolved = await buildSkillDeletePlan(input)
  const skills: SkillDeleteResultEntry[] = []
  for (const { entry, nested } of groupNestedSkills(resolved.plan.skills, resolved.semantics)) {
    // Nested content moves with its folder; links to it from elsewhere join the same transaction.
    const links = nested.flatMap((skill) =>
      skill.placements.filter((placement) => placement.kind !== 'canonical')
    )
    const result: SkillDeleteResultEntry = entry.blocked
      ? {
          id: entry.id,
          name: entry.name,
          status: 'skipped',
          blocked: entry.blocked,
          removedPaths: []
        }
      : await deleteOneSkill(
          { ...entry, placements: [...entry.placements, ...links] },
          resolved,
          input
        )
    const removed = result.status === 'deleted'
    skills.push(
      result,
      ...nested.map(({ id, name, placements }) => ({
        ...result,
        id,
        name,
        removedPaths: removed
          ? planSkillDeleteMoves(placements, resolved.toFilesystemPath).map(
              (move) => move.sourcePath
            )
          : []
      }))
    )
  }
  // Clear coalesced, per-root and retained pre-delete answers or the removed skill row reappears.
  clearSkillDiscoveryCaches()
  recordSkillDeleteOperation({
    operationId: resolved.plan.operationId,
    hostKind: input.target.kind,
    skills,
    // Log hashed root ids only; labels and paths expose private names.
    rootIds: [
      ...new Set(
        [...resolved.placementRoots.values()].flatMap((placements) =>
          placements.map((placement) => placement.root.id)
        )
      )
    ]
  })
  return { operationId: resolved.plan.operationId, skills }
}

async function deleteOneSkill(
  entry: SkillDeletePlanEntry,
  resolved: ResolvedSkillDeletePlan,
  input: SkillDeleteServiceInput
): Promise<SkillDeleteResultEntry> {
  const api = nativeSkillPathSemantics().sep === '\\' ? pathWin32 : pathPosix
  const canonical = entry.placements.find((placement) => placement.kind === 'canonical')
  // Install locks literal placement paths, so realpath keys would not contend under symlinked homes. Without canonical placement, prefer an owned alias over external content.
  const lockKeyPath = resolved.toFilesystemPath(
    canonical?.path ?? entry.placements[0]?.path ?? api.dirname(entry.canonicalPath)
  )
  let releaseLock: (() => Promise<void>) | undefined
  try {
    releaseLock = await acquireSkillInstallLock({
      path: skillInstallLockPath(input.stateDirectory, lockKeyPath),
      ...(input.lockTimeoutMs === undefined ? {} : { timeoutMs: input.lockTimeoutMs })
    })
  } catch {
    return { id: entry.id, name: entry.name, status: 'busy', removedPaths: [] }
  }
  try {
    if (!(await replayKeptSkillDeleteJournal(input, lockKeyPath))) {
      return { id: entry.id, name: entry.name, status: 'failed', removedPaths: [] }
    }
    await settleSkillInstallBeforeDelete(input.stateDirectory, lockKeyPath, input.filesystem)
    return await runStagedDeletion(entry, resolved, input, lockKeyPath)
  } catch {
    await recoverSkillDeleteTransaction(input.stateDirectory, lockKeyPath, input.filesystem).catch(
      () => undefined
    )
    return { id: entry.id, name: entry.name, status: 'failed', removedPaths: [] }
  } finally {
    await releaseLock()
  }
}

/**
 * Finishes a delete journal startup kept for a stopped distro before this delete reuses its
 * slot, which would strand that delete's staged folders. False when it could not finish.
 */
async function replayKeptSkillDeleteJournal(
  input: SkillDeleteServiceInput,
  lockKeyPath: string
): Promise<boolean> {
  const kept = await readSkillDeleteJournalOrSetAsideUnparsable(input.stateDirectory, lockKeyPath)
  if (!kept) {
    return true
  }
  if ((kept.wslDistro ?? null) !== (input.wslDistro ?? null)) {
    return false
  }
  // Replay on its own filesystem so the journal's roots never widen this delete's authorization.
  const replayFilesystem = kept.wslDistro
    ? new WslSkillInstallFilesystem(kept.wslDistro, kept.allowedRoots)
    : input.filesystem
  await recoverSkillDeleteTransaction(input.stateDirectory, lockKeyPath, replayFilesystem)
  return !(await readSkillDeleteRecoveryJournal(input.stateDirectory, lockKeyPath))
}

async function runStagedDeletion(
  entry: SkillDeletePlanEntry,
  resolved: ResolvedSkillDeletePlan,
  input: SkillDeleteServiceInput,
  lockKeyPath: string
): Promise<SkillDeleteResultEntry> {
  const moves = planSkillDeleteMoves(entry.placements, resolved.toFilesystemPath)
  const rootPaths = resolved.placementRootPaths.map(resolved.toFilesystemPath)
  // Many repo roots can outgrow the journal limit; WSL replay is authorized from every placement root.
  const allowedRoots = input.wslDistro
    ? rootPaths
    : rootPaths.filter((root) =>
        moves.some((move) => skillPathInside(root, move.sourcePath, nativeSkillPathSemantics()))
      )
  const receiptInstalledAt =
    (await readSkillInstallReceipt(input.stateDirectory, lockKeyPath))?.installedAt ?? null
  const journal = (
    phase: SkillDeleteJournalV1['phase'],
    movedCount: number
  ): SkillDeleteJournalV1 => ({
    schemaVersion: 1,
    operation: 'delete',
    phase,
    canonicalPath: lockKeyPath,
    wslDistro: input.wslDistro ?? null,
    allowedRoots,
    movedCount,
    moves,
    receiptInstalledAt
  })
  // Persist intent before rename so a crash cannot orphan staged directories.
  await writeSkillDeleteJournal(input.stateDirectory, journal('prepared', 0))

  const staging = await stageSkillDeleteMoves({
    moves,
    filesystem: input.filesystem,
    onProgress: (movedCount) =>
      writeSkillDeleteJournal(input.stateDirectory, journal('staging', movedCount))
  })
  if (staging.status !== 'staged') {
    return staging.status === 'partial'
      ? {
          id: entry.id,
          name: entry.name,
          status: 'partial',
          removedPaths: [],
          stagedPaths: staging.stagedPaths
        }
      : await failedStagingResult(input.stateDirectory, lockKeyPath, entry)
  }

  const staged = journal('staged', moves.length)
  await writeSkillDeleteJournal(input.stateDirectory, staged)
  const removal = await removeStagedSkillDeleteMoves(moves, input.filesystem)
  let stateRemoved = true
  try {
    await removeDeletedSkillState(input.stateDirectory, staged, input.filesystem)
  } catch {
    stateRemoved = false
  }
  if (removal.unremoved.length === 0 && stateRemoved) {
    await rm(skillDeleteJournalPath(input.stateDirectory, lockKeyPath), { force: true })
  }
  return {
    id: entry.id,
    name: entry.name,
    // Full staging removes discovered content; receipt-cleanup failure keeps its retry journal.
    status: removal.unremoved.length > 0 ? 'partial' : 'deleted',
    removedPaths: sourcePathsFor(moves, removal.removedPaths),
    ...(removal.unremoved.length > 0 ? { stagedPaths: removal.unremoved } : {})
  }
}

async function failedStagingResult(
  stateDirectory: string,
  lockKeyPath: string,
  entry: SkillDeletePlanEntry
): Promise<SkillDeleteResultEntry> {
  await rm(skillDeleteJournalPath(stateDirectory, lockKeyPath), { force: true })
  return { id: entry.id, name: entry.name, status: 'failed', removedPaths: [] }
}

function sourcePathsFor(
  moves: readonly SkillDeleteJournalMove[],
  removedSourcePaths: readonly string[]
): string[] {
  const removed = new Set(removedSourcePaths)
  return moves.filter((move) => removed.has(move.sourcePath)).map((move) => move.sourcePath)
}
