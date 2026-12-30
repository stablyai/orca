import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  ManagedSkillInstall,
  SkillPlacementResult
} from '../../../shared/skills/installation/skill-install-contract'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { SkillInstalledFileMode } from '../filesystem/skill-install-filesystem'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { stablePathId } from '../discovery/skill-discovery-classification'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'

export type SkillInstallReceiptV1 = {
  schemaVersion: 1
  packageId: string
  versionId: string
  packageDigest: string
  bundleDigest?: string
  archiveSha256: string
  scope: 'global' | 'workspace'
  destinationIdentity: string
  canonicalPath: string
  placements: SkillPlacementResult[]
  providers?: string[]
  previousVersionId?: string
  installedAt: string
  hostIdentity: string
  fileModes?: SkillInstalledFileMode[]
  wslDistro?: string
}

function normalizedSkillInstallPath(canonicalPath: string): string {
  const normalized = resolve(canonicalPath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function skillInstallStateKey(canonicalPath: string): string {
  return createHash('sha256').update(normalizedSkillInstallPath(canonicalPath)).digest('hex')
}

export function skillInstallReceiptPath(stateDirectory: string, canonicalPath: string): string {
  return join(stateDirectory, 'receipts', `${skillInstallStateKey(canonicalPath)}.json`)
}

export async function writeSkillStateFile(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await renameWithWindowsRetry(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

function isReceipt(value: unknown): value is SkillInstallReceiptV1 {
  if (!value || typeof value !== 'object') {
    return false
  }
  const receipt = value as Partial<SkillInstallReceiptV1>
  return (
    receipt.schemaVersion === 1 &&
    typeof receipt.packageId === 'string' &&
    typeof receipt.versionId === 'string' &&
    typeof receipt.packageDigest === 'string' &&
    (receipt.bundleDigest === undefined || typeof receipt.bundleDigest === 'string') &&
    typeof receipt.archiveSha256 === 'string' &&
    (receipt.scope === 'global' || receipt.scope === 'workspace') &&
    typeof receipt.destinationIdentity === 'string' &&
    typeof receipt.canonicalPath === 'string' &&
    Array.isArray(receipt.placements) &&
    (receipt.providers === undefined ||
      (Array.isArray(receipt.providers) &&
        receipt.providers.every((provider) => typeof provider === 'string'))) &&
    typeof receipt.installedAt === 'string' &&
    typeof receipt.hostIdentity === 'string' &&
    (receipt.fileModes === undefined ||
      (Array.isArray(receipt.fileModes) &&
        receipt.fileModes.every(
          (file) => typeof file.path === 'string' && typeof file.executable === 'boolean'
        ))) &&
    (receipt.wslDistro === undefined || typeof receipt.wslDistro === 'string')
  )
}

/** Marked for a WSL host's takeover: readers of version 1, older builds too, see no receipt. */
export const HANDOVER_RECEIPT_VERSION = 2

export function parseStoredSkillReceipt(
  value: unknown
): { receipt: SkillInstallReceiptV1; handoverOperationId?: string } | null {
  if (isReceipt(value)) {
    return { receipt: value }
  }
  if (!isPlainRecord(value) || value.schemaVersion !== HANDOVER_RECEIPT_VERSION) {
    return null
  }
  const { handoverOperationId, ...rest } = value
  const receipt: unknown = { ...rest, schemaVersion: 1 }
  return isReceipt(receipt) && typeof handoverOperationId === 'string'
    ? { receipt, handoverOperationId }
    : null
}

// Same identity as native discovery's row id, so Share matches this install, not a namesake.
async function discoveredSkillIds(receipt: SkillInstallReceiptV1): Promise<string[]> {
  const directories = [
    receipt.canonicalPath,
    // An independent copy is its own discovery row; an alias resolves to the canonical path.
    ...receipt.placements
      .filter(
        (placement) =>
          placement?.topology === 'independent-copy' &&
          (placement.status === 'installed' || placement.status === 'unchanged') &&
          typeof placement.path === 'string'
      )
      .map((placement) => placement.path)
  ]
  const ids = await Promise.all(
    directories.map(async (directory) => {
      const skillFilePath = join(directory, 'SKILL.md')
      // The stopped-distro check covers only the canonical path; resolving a copy could start a distro.
      const canonicalPath =
        directory !== receipt.canonicalPath && isWslBackedPath(directory)
          ? skillFilePath
          : await realpath(skillFilePath).catch(() => skillFilePath)
      return stablePathId(canonicalPath)
    })
  )
  return [...new Set(ids)].slice(0, 64)
}

export async function listManagedSkillInstalls(
  stateDirectory: string,
  options?: {
    observeReceipt?: (receipt: SkillInstallReceiptV1) => Promise<{ observedDigest: string } | null>
    /** Why its files must not be read now; the saved state is listed instead. */
    uncheckedReceipt?: (receipt: SkillInstallReceiptV1) => Promise<ManagedSkillInstall['unchecked']>
  }
): Promise<Omit<ManagedSkillInstall, 'destination'>[]> {
  const receiptsDirectory = join(stateDirectory, 'receipts')
  const entries = (await readdir(receiptsDirectory, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .slice(0, 2048)
  const installs = await Promise.all(
    entries.map(async (entry): Promise<Omit<ManagedSkillInstall, 'destination'> | null> => {
      const stored = await readFile(join(receiptsDirectory, entry.name), 'utf8')
        .then((value) => parseStoredSkillReceipt(JSON.parse(value)))
        .catch(() => null)
      if (!stored) {
        return null
      }
      const parsed = stored.receipt
      const unchecked =
        (await options?.uncheckedReceipt?.(parsed)) ??
        (stored.handoverOperationId && parsed.wslDistro
          ? { distro: parsed.wslDistro, stopped: false }
          : undefined)
      const observed = unchecked
        ? { observedDigest: parsed.packageDigest }
        : options?.observeReceipt
          ? await options.observeReceipt(parsed).catch(() => null)
          : await nativeSkillInstallFilesystem
              .observeSkill(parsed.canonicalPath, parsed.fileModes)
              .catch(() => null)
      const state = observed
        ? observed.observedDigest === parsed.packageDigest
          ? 'unchanged'
          : 'modified'
        : 'missing'
      return {
        name: basename(parsed.canonicalPath),
        packageId: parsed.packageId,
        versionId: parsed.versionId,
        packageDigest: parsed.packageDigest,
        ...(parsed.bundleDigest ? { bundleDigest: parsed.bundleDigest } : {}),
        scope: parsed.scope,
        destinationIdentity: parsed.destinationIdentity,
        installedAt: parsed.installedAt,
        ...(parsed.providers ? { providers: parsed.providers } : {}),
        ...(unchecked ? { unchecked } : {}),
        // WSL discovery hashes the Linux path, which this side cannot name, so Share matches by name.
        ...(unchecked || parsed.wslDistro || state === 'missing'
          ? {}
          : { discoveredSkillIds: await discoveredSkillIds(parsed) }),
        state
      }
    })
  )
  return installs
    .filter((install): install is Omit<ManagedSkillInstall, 'destination'> => install !== null)
    .sort((left, right) => right.installedAt.localeCompare(left.installedAt))
}

export async function readSkillInstallReceipt(
  stateDirectory: string,
  canonicalPath: string
): Promise<SkillInstallReceiptV1 | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(skillInstallReceiptPath(stateDirectory, canonicalPath), 'utf8')
    )
    return isReceipt(parsed) &&
      normalizedSkillInstallPath(parsed.canonicalPath) === normalizedSkillInstallPath(canonicalPath)
      ? parsed
      : null
  } catch {
    return null
  }
}

export async function writeSkillInstallReceipt(
  stateDirectory: string,
  receipt: SkillInstallReceiptV1
): Promise<void> {
  await writeSkillStateFile(skillInstallReceiptPath(stateDirectory, receipt.canonicalPath), receipt)
}

export async function removeSkillInstallReceipt(
  stateDirectory: string,
  canonicalPath: string
): Promise<void> {
  await rm(skillInstallReceiptPath(stateDirectory, canonicalPath), { force: true })
}
