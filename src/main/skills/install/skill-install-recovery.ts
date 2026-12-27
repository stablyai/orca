import { lstat, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { SkillBundleEntrySchema } from '../../../shared/skills/packages/skill-bundle-manifest'
import { isSkillExtractionRootName } from '../transaction-state/skill-extraction-recovery'
import {
  skillInstallStateKey,
  writeSkillInstallReceipt,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem,
  type SkillInstalledFileMode
} from '../filesystem/skill-install-filesystem'
import { retireUncommittedSkillPlacementJournal } from '../provider-placement/skill-placement-transaction'

type InstallJournalPhase =
  | 'prepared'
  | 'backup-created'
  | 'canonical-placed'
  | 'receipt-published'
  | 'complete'

const SKILL_TRANSACTION_JOURNAL_MAX_BYTES = 4 * 1024 * 1024

export type SkillInstallJournalV1 = {
  schemaVersion: 1
  operation: 'install'
  phase: InstallJournalPhase
  canonicalPath: string
  extractionPath: string
  stagingPath: string
  backupPath: string
  backupDigest: string | null
  stagingFileModes: SkillInstalledFileMode[]
  backupFileModes: SkillInstalledFileMode[]
  receipt: SkillInstallReceiptV1
}

export function skillInstallJournalPath(stateDirectory: string, canonicalPath: string): string {
  return join(stateDirectory, 'journals', `${skillInstallStateKey(canonicalPath)}.json`)
}

export async function skillInstallPathExists(path: string): Promise<boolean> {
  return Boolean(await lstat(path).catch(() => null))
}

function isBundleSelectionPath(path: unknown, parent: string): boolean {
  if (typeof path !== 'string') {
    return false
  }
  const selection = resolve(path)
  const selectedDirectory = dirname(selection)
  const extractionRoot = dirname(selectedDirectory)
  return (
    basename(selectedDirectory) === 'selected' &&
    dirname(extractionRoot) === parent &&
    isSkillExtractionRootName(basename(extractionRoot)) &&
    SkillBundleEntrySchema.shape.id.safeParse(basename(selection)).success
  )
}

function isInstallJournal(value: unknown, canonicalPath: string): value is SkillInstallJournalV1 {
  if (!value || typeof value !== 'object') {
    return false
  }
  const journal = value as Partial<SkillInstallJournalV1>
  const parent = dirname(resolve(canonicalPath))
  const name = basename(canonicalPath)
  const ownedPath = (path: unknown, prefix: string): path is string =>
    typeof path === 'string' &&
    dirname(resolve(path)) === parent &&
    basename(path).startsWith(prefix)
  return (
    journal.schemaVersion === 1 &&
    journal.operation === 'install' &&
    typeof journal.phase === 'string' &&
    journal.canonicalPath === canonicalPath &&
    (ownedPath(journal.extractionPath, '.orca-skill-extract-') ||
      isBundleSelectionPath(journal.extractionPath, parent)) &&
    ownedPath(journal.stagingPath, `.${name}.orca-staging-`) &&
    ownedPath(journal.backupPath, `.${name}.orca-backup-`) &&
    journal.extractionPath !== journal.stagingPath &&
    journal.extractionPath !== journal.backupPath &&
    journal.stagingPath !== journal.backupPath &&
    (journal.backupDigest === null ||
      (typeof journal.backupDigest === 'string' && /^[a-f0-9]{64}$/.test(journal.backupDigest))) &&
    Array.isArray(journal.stagingFileModes) &&
    Array.isArray(journal.backupFileModes) &&
    [...journal.stagingFileModes, ...journal.backupFileModes].every(
      (file) => typeof file.path === 'string' && typeof file.executable === 'boolean'
    ) &&
    Boolean(journal.receipt) &&
    journal.receipt?.canonicalPath === canonicalPath &&
    typeof journal.receipt?.packageDigest === 'string'
  )
}

export async function readSkillInstallRecoveryJournal(
  stateDirectory: string,
  canonicalPath: string
): Promise<SkillInstallJournalV1 | null> {
  try {
    const value: unknown = JSON.parse(
      (
        await readNodeFileWithinLimit(
          skillInstallJournalPath(stateDirectory, canonicalPath),
          SKILL_TRANSACTION_JOURNAL_MAX_BYTES
        )
      ).buffer.toString('utf8')
    )
    if (!isInstallJournal(value, canonicalPath)) {
      throw new Error('skill-install-journal-invalid')
    }
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function skillInstallDestinationMatches(
  path: string,
  digest: string,
  filesystem: SkillInstallFilesystem = nativeSkillInstallFilesystem,
  files?: readonly SkillInstalledFileMode[]
): Promise<boolean> {
  try {
    return (await filesystem.observeSkill(path, files)).observedDigest === digest
  } catch {
    return false
  }
}

export async function cleanSkillInstallJournalFiles(
  journal: SkillInstallJournalV1,
  filesystem: SkillInstallFilesystem = nativeSkillInstallFilesystem
): Promise<void> {
  await filesystem.remove(journal.extractionPath)
  await removeJournalOwnedSkill(
    journal.stagingPath,
    journal.receipt.packageDigest,
    journal.stagingFileModes,
    filesystem
  )
  await removeJournalOwnedSkill(
    journal.backupPath,
    journal.backupDigest,
    journal.backupFileModes,
    filesystem
  )
}

async function finishSkillInstallRollback(
  stateDirectory: string,
  journal: SkillInstallJournalV1,
  filesystem: SkillInstallFilesystem
): Promise<void> {
  await cleanSkillInstallJournalFiles(journal, filesystem)
  // Why: placement commits only after canonical-placed, so earlier phases own an unused journal.
  if (journal.phase === 'prepared' || journal.phase === 'backup-created') {
    await retireUncommittedSkillPlacementJournal(stateDirectory, journal.receipt)
  }
  await rm(skillInstallJournalPath(stateDirectory, journal.canonicalPath), { force: true })
}

async function removeJournalOwnedSkill(
  path: string,
  expectedDigest: string | null,
  files: readonly SkillInstalledFileMode[],
  filesystem: SkillInstallFilesystem
): Promise<void> {
  if (!(await skillInstallPathExists(path))) {
    return
  }
  if (
    !expectedDigest ||
    !(await skillInstallDestinationMatches(path, expectedDigest, filesystem, files))
  ) {
    throw new Error('skill-install-recovery-conflict')
  }
  await filesystem.remove(path)
}

/** Before a delete: otherwise recovery finds the skill gone and restores the version it replaced. */
export async function settleSkillInstallBeforeDelete(
  stateDirectory: string,
  canonicalPath: string,
  filesystem: SkillInstallFilesystem
): Promise<void> {
  const journal = await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath).catch(
    (error: unknown) => {
      // Recovery never acts on an invalid journal; an unreadable one may be valid later.
      if (isFilesystemError(error)) {
        throw error
      }
      return null
    }
  )
  if (!journal?.backupDigest || !(await skillInstallPathExists(journal.backupPath))) {
    return
  }
  const backup = await filesystem
    .observeSkill(journal.backupPath, journal.backupFileModes)
    .catch((error: unknown) => {
      if (isFilesystemError(error)) {
        throw error
      }
      return null
    })
  if (backup?.observedDigest !== journal.backupDigest) {
    return
  }
  try {
    await recoverSkillInstallTransaction(stateDirectory, canonicalPath, filesystem)
  } catch (error) {
    if (!(await skillInstallPathExists(canonicalPath))) {
      throw error
    }
    // An edited skill never matches the update, so drop the replaced version directly.
    // Staging that no longer matches the update may hold user files, so leave it.
    if (
      await skillInstallDestinationMatches(
        journal.stagingPath,
        journal.receipt.packageDigest,
        filesystem,
        journal.stagingFileModes
      )
    ) {
      await filesystem.remove(journal.stagingPath)
    }
    await removeJournalOwnedSkill(
      journal.backupPath,
      journal.backupDigest,
      journal.backupFileModes,
      filesystem
    )
    await rm(skillInstallJournalPath(stateDirectory, canonicalPath), { force: true })
  }
}

function isFilesystemError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code !== 'ENOENT'
}

export async function recoverSkillInstallTransaction(
  stateDirectory: string,
  canonicalPath: string,
  filesystem: SkillInstallFilesystem = nativeSkillInstallFilesystem
): Promise<void> {
  const journal = await readSkillInstallRecoveryJournal(stateDirectory, canonicalPath)
  if (!journal) {
    return
  }
  const destinationExists = await skillInstallPathExists(canonicalPath)
  const backupExists = await skillInstallPathExists(journal.backupPath)
  const destinationIsRequested =
    destinationExists &&
    (await skillInstallDestinationMatches(
      canonicalPath,
      journal.receipt.packageDigest,
      filesystem,
      journal.receipt.fileModes
    ))

  if (destinationIsRequested) {
    await writeSkillInstallReceipt(stateDirectory, journal.receipt)
    await cleanSkillInstallJournalFiles(journal, filesystem)
    await rm(skillInstallJournalPath(stateDirectory, canonicalPath), { force: true })
    return
  }
  if (!destinationExists && backupExists) {
    if (
      !journal.backupDigest ||
      !(await skillInstallDestinationMatches(
        journal.backupPath,
        journal.backupDigest,
        filesystem,
        journal.backupFileModes
      ))
    ) {
      throw new Error('skill-install-recovery-conflict')
    }
    await filesystem.rename(journal.backupPath, canonicalPath)
    await finishSkillInstallRollback(stateDirectory, journal, filesystem)
    return
  }
  if (
    journal.phase === 'backup-created' &&
    destinationExists &&
    !backupExists &&
    journal.backupDigest &&
    (await skillInstallDestinationMatches(
      canonicalPath,
      journal.backupDigest,
      filesystem,
      journal.backupFileModes
    ))
  ) {
    await finishSkillInstallRollback(stateDirectory, journal, filesystem)
    return
  }
  if (journal.phase === 'prepared' && !backupExists) {
    await finishSkillInstallRollback(stateDirectory, journal, filesystem)
    return
  }
  throw new Error('skill-install-recovery-conflict')
}
