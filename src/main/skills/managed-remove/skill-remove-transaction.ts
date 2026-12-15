import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  SkillInstallResult,
  SkillPlacementResult
} from '../../../shared/skills/installation/skill-install-contract'
import {
  acquireSkillInstallLock,
  skillInstallLockPath
} from '../transaction-state/skill-install-lock'
import {
  readSkillInstallReceipt,
  removeSkillInstallReceipt,
  writeSkillStateFile,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import { isRemovableSkillPlacement } from '../provider-placement/skill-removable-placement'
import {
  recoverSkillRemovalTransaction,
  skillRemovalJournalPath,
  skillRemovalPathExists,
  type RemovalMove,
  type SkillRemovalJournalV1
} from './skill-remove-recovery'
import { recoverSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction'
import { recoverSkillInstallTransaction } from '../install/skill-install-recovery'
import { historicalSuccessfulProviderRoots } from '../provider-placement/skill-install-historical-provider-roots'

export type LocalSkillRemovalInput = {
  operationId: string
  canonicalPath: string
  stateDirectory: string
  allowedProviderRoots: readonly string[]
  /** Removes only a skill whose receipt names this package, checked under the lock. */
  expectedReceiptPackageId?: string
  /** Removes only a skill whose receipt records this installer (`installedBy`), checked under the lock. */
  expectedReceiptInstalledBy?: string
  conflictResolution?: 'replace-and-discard-local' | 'cancel'
  filesystem?: SkillInstallFilesystem
}

function conflictResult(
  input: LocalSkillRemovalInput,
  receipt: SkillInstallReceiptV1 | null,
  kind: 'modified' | 'unowned' | 'external-link' | 'name-collision'
): SkillInstallResult {
  const code = `skill-removal-conflict-${kind}`
  return {
    operationId: input.operationId,
    status: 'conflict',
    name: basename(input.canonicalPath),
    packageDigest: receipt?.packageDigest ?? '',
    canonicalPath: input.canonicalPath,
    placements: [],
    conflict: { kind },
    errorCategory: code,
    failure: { category: 'conflict', code, retryable: false }
  }
}

async function inspectCanonicalRemoval(
  input: LocalSkillRemovalInput,
  receipt: SkillInstallReceiptV1 | null
): Promise<'missing' | 'owned' | 'modified' | 'unowned' | 'external-link' | 'name-collision'> {
  const stat = await lstat(input.canonicalPath).catch(() => null)
  if (!stat) {
    return receipt ? 'missing' : 'unowned'
  }
  if (!receipt) {
    return 'unowned'
  }
  if (stat.isSymbolicLink()) {
    return 'external-link'
  }
  if (!stat.isDirectory()) {
    return 'name-collision'
  }
  const observed = await (input.filesystem ?? nativeSkillInstallFilesystem)
    .observeSkill(input.canonicalPath, receipt.fileModes)
    .catch(() => null)
  return observed?.observedDigest === receipt.packageDigest ? 'owned' : 'modified'
}

export async function removeLocalSharedSkill(
  input: LocalSkillRemovalInput
): Promise<SkillInstallResult> {
  const filesystem = input.filesystem ?? nativeSkillInstallFilesystem
  const releaseLock = await acquireSkillInstallLock({
    path: skillInstallLockPath(input.stateDirectory, input.canonicalPath)
  })
  try {
    const historicalReceipt = await readSkillInstallReceipt(
      input.stateDirectory,
      input.canonicalPath
    )
    filesystem.authorizeRoots?.(historicalSuccessfulProviderRoots(historicalReceipt))
    await recoverSkillRemovalTransaction(input.stateDirectory, input.canonicalPath, filesystem)
    await recoverSkillInstallTransaction(input.stateDirectory, input.canonicalPath, filesystem)
    await recoverSkillPlacementTransaction(input.stateDirectory, input.canonicalPath, filesystem)
    const receipt = await readSkillInstallReceipt(input.stateDirectory, input.canonicalPath)
    const state = await inspectCanonicalRemoval(input, receipt)
    if (!receipt) {
      return conflictResult(input, null, 'unowned')
    }
    if (
      (input.expectedReceiptPackageId !== undefined &&
        receipt.packageId !== input.expectedReceiptPackageId) ||
      (input.expectedReceiptInstalledBy !== undefined &&
        receipt.installedBy !== input.expectedReceiptInstalledBy)
    ) {
      return conflictResult(input, receipt, 'unowned')
    }
    if (state === 'unowned' || state === 'external-link' || state === 'name-collision') {
      return conflictResult(input, receipt, state)
    }
    if (state === 'modified' && input.conflictResolution !== 'replace-and-discard-local') {
      return conflictResult(input, receipt, 'modified')
    }

    const providerRoots = historicalSuccessfulProviderRoots(receipt)
    const allowedProviderRoots = [...input.allowedProviderRoots, ...providerRoots]
    const roots = await filesystem
      .inspectPaths?.([dirname(input.canonicalPath), ...providerRoots])
      .catch(() => null)
    const entryKey = (path: string): string => {
      const parent = dirname(path)
      return join(roots?.get(parent)?.realpath ?? parent, basename(path))
    }
    const planned = new Set<string>()
    if (state !== 'missing') {
      planned.add(entryKey(input.canonicalPath))
    }

    const removedPlacements: SkillPlacementResult[] = []
    const skippedPlacements: SkillPlacementResult[] = []
    const moves: RemovalMove[] = []
    for (const placement of receipt.placements) {
      if (placement.topology === 'canonical-copy') {
        continue
      }
      const key = entryKey(placement.path)
      if (planned.has(key)) {
        continue
      }
      if (
        await isRemovableSkillPlacement({
          placement,
          receipt,
          allowedProviderRoots,
          filesystem
        })
      ) {
        planned.add(key)
        moves.push({
          sourcePath: placement.path,
          backupPath: join(
            dirname(placement.path),
            `.${basename(placement.path)}.orca-remove-backup-${randomUUID()}`
          ),
          placement,
          ...(placement.topology === 'provider-alias'
            ? { expectedAliasTarget: receipt.canonicalPath }
            : { expectedDigest: receipt.packageDigest })
        })
      } else if (await skillRemovalPathExists(placement.path)) {
        skippedPlacements.push({
          ...placement,
          status: 'skipped',
          errorCategory: 'skill-removal-placement-modified-or-unowned',
          failure: {
            category: 'conflict',
            code: 'skill-removal-placement-modified-or-unowned',
            retryable: false
          }
        })
      }
    }
    if (state !== 'missing') {
      const canonicalDigest = await filesystem
        .observeSkill(input.canonicalPath, receipt.fileModes)
        .then((observed) => observed.observedDigest)
        .catch(() => null)
      if (!canonicalDigest) {
        return conflictResult(input, receipt, 'modified')
      }
      moves.push({
        sourcePath: input.canonicalPath,
        backupPath: join(
          dirname(input.canonicalPath),
          `.${basename(input.canonicalPath)}.orca-remove-backup-${randomUUID()}`
        ),
        placement: {
          provider: 'agent-skills',
          path: input.canonicalPath,
          topology: 'canonical-copy',
          status: 'installed'
        },
        expectedDigest: canonicalDigest
      })
    }
    const journal: SkillRemovalJournalV1 = {
      schemaVersion: 1,
      operation: 'remove',
      phase: 'prepared',
      canonicalPath: input.canonicalPath,
      movedCount: 0,
      moves,
      receipt,
      allowedProviderRoots: [...new Set(allowedProviderRoots)]
    }
    const statePath = skillRemovalJournalPath(input.stateDirectory, input.canonicalPath)
    await writeSkillStateFile(statePath, journal)
    for (const move of moves) {
      journal.movedCount += 1
      journal.phase = 'moving'
      await writeSkillStateFile(statePath, journal)
      await filesystem.rename(move.sourcePath, move.backupPath)
      removedPlacements.push({ ...move.placement, status: 'removed' })
    }
    await removeSkillInstallReceipt(input.stateDirectory, input.canonicalPath)
    journal.phase = 'receipt-removed'
    await writeSkillStateFile(statePath, journal)
    await recoverSkillRemovalTransaction(input.stateDirectory, input.canonicalPath, filesystem)
    return {
      operationId: input.operationId,
      status: skippedPlacements.length > 0 ? 'partial' : 'removed',
      name: basename(input.canonicalPath),
      packageDigest: receipt.packageDigest,
      canonicalPath: input.canonicalPath,
      placements: [...removedPlacements, ...skippedPlacements]
    }
  } catch (error) {
    await recoverSkillRemovalTransaction(
      input.stateDirectory,
      input.canonicalPath,
      filesystem
    ).catch(() => undefined)
    throw error
  } finally {
    await releaseLock()
  }
}
