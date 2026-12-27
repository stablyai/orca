import { lstat, rename, rm } from 'node:fs/promises'
import { join, posix as pathPosix, win32 as pathWin32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import {
  SKILL_DELETE_PLACEMENT_KINDS,
  type SkillDeletePlacementKind
} from '../../../shared/skills/deletion/skill-delete-contract'
import {
  nativeSkillPathSemantics,
  skillPathInside
} from '../../../shared/skills/paths/skill-path-containment'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import {
  readSkillInstallReceipt,
  removeSkillInstallReceipt,
  skillInstallStateKey,
  writeSkillStateFile
} from '../transaction-state/skill-install-provenance'
import { discardSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction'
import { SKILL_FILE_NAME } from '../discovery/skill-root-file-walk'
import { isSkillDeleteStagedName } from './skill-delete-staging-names'

const JOURNAL_MAX_BYTES = 4 * 1024 * 1024

export type SkillDeleteJournalMove = {
  sourcePath: string
  stagedPath: string
  kind: SkillDeletePlacementKind
}

/** Without install receipts, validate replay by containment/placement. Persist distro and roots because startup has no workspace or target from which to reconstruct them. */
export type SkillDeleteJournalV1 = {
  schemaVersion: 1
  operation: 'delete'
  phase: 'prepared' | 'staging' | 'staged'
  /** Literal canonical-placement directory; lock and journal filename use this spelling. */
  canonicalPath: string
  /** Startup rebuilds the guest filesystem from this distro; journal paths already use its accepted spelling. */
  wslDistro: string | null
  allowedRoots: string[]
  movedCount: number
  moves: SkillDeleteJournalMove[]
  /** `installedAt` of the receipt this delete owns; null when it had none. */
  receiptInstalledAt?: string | null
}

export function skillDeleteJournalPath(stateDirectory: string, canonicalPath: string): string {
  return join(stateDirectory, 'delete-journals', `${skillInstallStateKey(canonicalPath)}.json`)
}

function validMove(move: unknown, journal: SkillDeleteJournalV1): move is SkillDeleteJournalMove {
  if (typeof move !== 'object' || move === null) {
    return false
  }
  const candidate: Partial<SkillDeleteJournalMove> = move
  if (
    typeof candidate.sourcePath !== 'string' ||
    typeof candidate.stagedPath !== 'string' ||
    !SKILL_DELETE_PLACEMENT_KINDS.includes(candidate.kind as SkillDeletePlacementKind)
  ) {
    return false
  }
  const semantics = nativeSkillPathSemantics()
  const api = semantics.sep === '\\' ? pathWin32 : pathPosix
  return (
    api.dirname(candidate.sourcePath) === api.dirname(candidate.stagedPath) &&
    isSkillDeleteStagedName(
      api.basename(candidate.sourcePath),
      api.basename(candidate.stagedPath)
    ) &&
    journal.allowedRoots.some((root) => skillPathInside(root, candidate.sourcePath!, semantics))
  )
}

function isDeleteJournal(value: unknown, canonicalPath: string): value is SkillDeleteJournalV1 {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const journal: Partial<SkillDeleteJournalV1> = value
  if (
    journal.schemaVersion !== 1 ||
    journal.operation !== 'delete' ||
    journal.canonicalPath !== canonicalPath ||
    (journal.phase !== 'prepared' && journal.phase !== 'staging' && journal.phase !== 'staged') ||
    (typeof journal.wslDistro !== 'string' && journal.wslDistro !== null) ||
    !Array.isArray(journal.allowedRoots) ||
    !journal.allowedRoots.every((root) => typeof root === 'string') ||
    !Array.isArray(journal.moves) ||
    !Number.isInteger(journal.movedCount) ||
    (journal.receiptInstalledAt != null && typeof journal.receiptInstalledAt !== 'string')
  ) {
    return false
  }
  const candidate = journal as SkillDeleteJournalV1
  if (candidate.movedCount < 0 || candidate.movedCount > candidate.moves.length) {
    return false
  }
  const sources = new Set(candidate.moves.map((move: SkillDeleteJournalMove) => move?.sourcePath))
  return (
    sources.size === candidate.moves.length &&
    candidate.moves.every((move) => validMove(move, candidate))
  )
}

export async function writeSkillDeleteJournal(
  stateDirectory: string,
  journal: SkillDeleteJournalV1
): Promise<void> {
  // Size the longest form of this journal, so one recovery could not read back fails before any rename.
  const longest: SkillDeleteJournalV1 = {
    ...journal,
    phase: 'prepared',
    movedCount: journal.moves.length
  }
  if (Buffer.byteLength(`${JSON.stringify(longest)}\n`) > JOURNAL_MAX_BYTES) {
    throw new Error('skill-delete-journal-too-large')
  }
  await writeSkillStateFile(skillDeleteJournalPath(stateDirectory, journal.canonicalPath), journal)
}

/** The journal file's JSON; null when absent. A parse failure throws SyntaxError. */
async function readDeleteJournalJson(
  stateDirectory: string,
  canonicalPath: string
): Promise<{ parsed: unknown } | null> {
  try {
    const { buffer } = await readNodeFileWithinLimit(
      skillDeleteJournalPath(stateDirectory, canonicalPath),
      JOURNAL_MAX_BYTES
    )
    return { parsed: JSON.parse(buffer.toString('utf8')) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function readSkillDeleteRecoveryJournal(
  stateDirectory: string,
  canonicalPath: string
): Promise<SkillDeleteJournalV1 | null> {
  const read = await readDeleteJournalJson(stateDirectory, canonicalPath)
  if (!read) {
    return null
  }
  if (!isDeleteJournal(read.parsed, canonicalPath)) {
    throw new Error('skill-delete-journal-invalid')
  }
  return read.parsed
}

/**
 * This path's kept journal. Only one unusable for any path (unparsable, or invalid for its own
 * canonical path) moves aside out of the `.json` scan; a valid journal of another spelling sharing
 * the slot, a newer schema, or an I/O error throws and stays, so its staged folders are not stranded.
 */
export async function readSkillDeleteJournalOrSetAsideUnparsable(
  stateDirectory: string,
  canonicalPath: string
): Promise<SkillDeleteJournalV1 | null> {
  let read: { parsed: unknown } | null
  try {
    read = await readDeleteJournalJson(stateDirectory, canonicalPath)
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
    read = { parsed: undefined }
  }
  if (!read) {
    return null
  }
  const parsed = read.parsed
  const record: { schemaVersion?: unknown; canonicalPath?: unknown } | null =
    typeof parsed === 'object' && parsed !== null ? parsed : null
  if (typeof record?.schemaVersion === 'number' && record.schemaVersion > 1) {
    throw new Error('skill-delete-journal-newer-schema')
  }
  const ownPath = typeof record?.canonicalPath === 'string' ? record.canonicalPath : null
  if (ownPath !== null && isDeleteJournal(parsed, ownPath)) {
    if (ownPath !== canonicalPath) {
      throw new Error('skill-delete-journal-other-spelling')
    }
    return parsed
  }
  const path = skillDeleteJournalPath(stateDirectory, canonicalPath)
  await rename(path, `${path}.unparsable-${Date.now()}`)
  return null
}

/** The staged delete moved its skill away, so one here now is newer; unreadable counts as present. */
async function skillReinstalled(
  journal: SkillDeleteJournalV1,
  filesystem: SkillInstallFilesystem
): Promise<boolean> {
  const skillFile = join(journal.canonicalPath, SKILL_FILE_NAME)
  const missing = await lstat(skillFile).then(() => false, isDefinitiveAbsence)
  if (!missing || !journal.wslDistro) {
    return !missing
  }
  // A disconnected WSL share can look empty to the host.
  const inspections = await filesystem.inspectPaths?.([skillFile])
  return inspections?.get(skillFile)?.kind !== 'missing'
}

/** Removes only the deleted install's state: a later install at this path keeps its own. */
export async function removeDeletedSkillState(
  stateDirectory: string,
  journal: SkillDeleteJournalV1,
  filesystem: SkillInstallFilesystem
): Promise<void> {
  const { canonicalPath, receiptInstalledAt } = journal
  const reinstalled = await skillReinstalled(journal, filesystem)
  if (!reinstalled) {
    await discardSkillPlacementTransaction(stateDirectory, canonicalPath, filesystem)
  }
  const receipt = await readSkillInstallReceipt(stateDirectory, canonicalPath)
  // Journals from older versions do not name their receipt.
  const ownsReceipt =
    receiptInstalledAt === undefined ? !reinstalled : receipt?.installedAt === receiptInstalledAt
  if (ownsReceipt) {
    await removeSkillInstallReceipt(stateDirectory, canonicalPath)
  }
}

export async function recoverSkillDeleteTransaction(
  stateDirectory: string,
  canonicalPath: string,
  filesystem: SkillInstallFilesystem = nativeSkillInstallFilesystem
): Promise<void> {
  const journal = await readSkillDeleteRecoveryJournal(stateDirectory, canonicalPath)
  if (!journal) {
    return
  }
  const staged = journal.moves.slice(0, journal.movedCount)
  if (journal.phase === 'staged') {
    for (const move of staged) {
      await filesystem.remove(move.stagedPath)
    }
    // Keep journal on receipt-cleanup failure so startup retries after idempotent staged removals.
    await removeDeletedSkillState(stateDirectory, journal, filesystem)
  } else {
    // Restore canonical before aliases by reversing staging; indexed iteration supports the Node 18 relay.
    let restoredEvery = true
    for (let index = staged.length - 1; index >= 0; index -= 1) {
      const move = staged[index]
      try {
        await filesystem.rename(move.stagedPath, move.sourcePath)
      } catch {
        // Absent staging means an unperformed intent or prior restore. Any other failure retains the journal for retry so parked content cannot be stranded.
        if (!(await skillStagedPathGone(move.stagedPath, filesystem))) {
          restoredEvery = false
        }
      }

      /** Require positive absence proof; unavailable inspection must retain the journal. */
      async function skillStagedPathGone(
        stagedPath: string,
        filesystem: SkillInstallFilesystem
      ): Promise<boolean> {
        const inspections = await filesystem.inspectPaths?.([stagedPath]).catch(() => null)
        return inspections?.get(stagedPath)?.kind === 'missing'
      }
    }
    if (!restoredEvery) {
      return
    }
  }
  await rm(skillDeleteJournalPath(stateDirectory, canonicalPath), { force: true })
}
