import { timingSafeEqual } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type {
  LinuxPackageInstallRecovery,
  LinuxRootPackageType
} from '#shared/updater/update-status-types'
import { getLinuxRootPackageType } from './linux-update-package-type'
import { buildLinuxPackageInstallCommand } from './linux-package-install-command'
import {
  captureEntryIdentity,
  decodeExpectedDigest,
  removeCachedLinuxPackageArtifact,
  resolveReadOnlyPendingCacheEntryPath,
  streamSha512,
  type CachedEntryIdentity,
  type RemoveCachedLinuxPackageOptions
} from './linux-package-cache-containment'
import {
  prepareLinuxPackageCacheForDownloadWithRetained,
  type PrepareLinuxPackageCacheOptions,
  type PrepareLinuxPackageCacheResult,
  type VerifiedReadOnlyLinuxPackageReuse
} from './linux-package-cache-preparation'

export {
  removeCachedLinuxPackageArtifact,
  type CachedEntryIdentity,
  type PrepareLinuxPackageCacheOptions,
  type PrepareLinuxPackageCacheResult,
  type RemoveCachedLinuxPackageOptions,
  type VerifiedReadOnlyLinuxPackageReuse
}

export type LinuxPackageArtifact = {
  packageType: LinuxRootPackageType
  version: string
  path: string
  sha512: string
}

export type LinuxPackageRecoveryUnavailableReason =
  | 'missing'
  | 'not-regular'
  | 'hash-mismatch'
  | 'no-sudo'
  | 'no-package-manager'
  | 'invalid-package-path'
  | 'read-failed'

export type LinuxPackageInstructionsResult =
  | { ok: true; command: string; packageFileName: string }
  | { ok: false; reason: LinuxPackageRecoveryUnavailableReason }

export type LinuxPackageRevealResult =
  | { ok: true; path: string }
  | { ok: false; reason: LinuxPackageRecoveryUnavailableReason }

type ValidationResult =
  | { ok: true; artifact: LinuxPackageArtifact }
  | { ok: false; reason: 'missing' | 'not-regular' | 'hash-mismatch' | 'read-failed' }

let trackedArtifact: LinuxPackageArtifact | null = null
// Retain the last captured package so Retry Download can validate and evict it even after recovery clears.
let lastCachedArtifact: LinuxPackageArtifact | null = null
// Deduplicate hashing at the IPC boundary even if clients debounce clicks.
const inFlightValidations = new WeakMap<LinuxPackageArtifact, Promise<ValidationResult>>()
// Retain the exact invalid entry observed for an artifact so recovery eviction verifies identity before unlinking.
const lastInvalidEntryByArtifact = new WeakMap<
  LinuxPackageArtifact,
  { canonicalPath: string; identity: CachedEntryIdentity }
>()

export function getTrackedLinuxPackageArtifact(): LinuxPackageArtifact | null {
  return trackedArtifact
}

export function clearTrackedLinuxPackageArtifact(): void {
  trackedArtifact = null
}

export function clearTrackedLinuxPackageArtifactForOtherVersion(version: unknown): void {
  // Missing version metadata does not prove another update cycle has started.
  if (typeof version !== 'string' || version.length === 0) {
    return
  }
  if (trackedArtifact && version !== trackedArtifact.version) {
    trackedArtifact = null
  }
  if (lastCachedArtifact && version !== lastCachedArtifact.version) {
    lastCachedArtifact = null
  }
}

/** Match electron-updater’s decoded cache filename; reject malformed or conflicting digests. */
function resolveExpectedSha512(
  files: unknown,
  downloadedFile: string,
  packageType: LinuxRootPackageType
): string | null {
  if (!Array.isArray(files)) {
    return null
  }
  const targetName = path.basename(downloadedFile)
  const extension = `.${packageType}`
  let resolved: string | null = null
  for (const entry of files) {
    const url = (entry as { url?: unknown })?.url
    if (typeof url !== 'string' || url.length === 0) {
      continue
    }
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(url, 'http://update-file-name.invalid/').pathname)
    } catch {
      return null
    }
    if (
      !pathname.toLowerCase().endsWith(extension) ||
      path.posix.basename(pathname) !== targetName
    ) {
      continue
    }
    const sha512 = (entry as { sha512?: unknown })?.sha512
    if (typeof sha512 !== 'string' || sha512.length === 0) {
      return null
    }
    if (resolved !== null && resolved !== sha512) {
      return null
    }
    resolved = sha512
  }
  return resolved
}

/** Trust only the release event’s digest; retain the download for manual recovery. */
export function captureLinuxPackageArtifactForType(
  event: unknown,
  packageType: LinuxRootPackageType
): LinuxPackageArtifact | null {
  const downloadedFile = (event as { downloadedFile?: unknown })?.downloadedFile
  const version = (event as { version?: unknown })?.version
  if (
    typeof downloadedFile !== 'string' ||
    !path.isAbsolute(downloadedFile) ||
    !downloadedFile.toLowerCase().endsWith(`.${packageType}`) ||
    typeof version !== 'string' ||
    version.length === 0
  ) {
    return null
  }
  const sha512 = resolveExpectedSha512(
    (event as { files?: unknown })?.files,
    downloadedFile,
    packageType
  )
  // Reject malformed release metadata before offering recovery that cannot validate.
  if (!sha512 || !decodeExpectedDigest(sha512)) {
    return null
  }
  const artifact = { packageType, version, path: downloadedFile, sha512 }
  trackedArtifact = artifact
  lastCachedArtifact = artifact
  return artifact
}

/** Trust only the release event’s digest; retain the download for manual recovery. */
export function captureLinuxPackageArtifact(event: unknown): LinuxPackageArtifact | null {
  const packageType = getLinuxRootPackageType()
  return packageType ? captureLinuxPackageArtifactForType(event, packageType) : null
}

/** Anchor paths under the real cache root to exclude other users’ swap locations; same-user writes remain possible. */
export async function isInUpdaterPendingCache(filePath: string): Promise<boolean> {
  try {
    return (await resolveReadOnlyPendingCacheEntryPath(filePath)) !== null
  } catch {
    return false
  }
}

async function validateArtifact(artifact: LinuxPackageArtifact): Promise<ValidationResult> {
  lastInvalidEntryByArtifact.delete(artifact)
  const expectedDigest = decodeExpectedDigest(artifact.sha512)
  if (!expectedDigest) {
    return { ok: false, reason: 'hash-mismatch' }
  }
  try {
    const canonicalPath = await resolveReadOnlyPendingCacheEntryPath(
      artifact.path,
      artifact.packageType
    )
    if (!canonicalPath) {
      return { ok: false, reason: 'not-regular' }
    }
    const stats = await fsp.lstat(canonicalPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      lastInvalidEntryByArtifact.set(artifact, {
        canonicalPath,
        identity: captureEntryIdentity(stats)
      })
      return { ok: false, reason: 'not-regular' }
    }
    const actualDigest = await streamSha512(canonicalPath)
    if (
      actualDigest.byteLength !== expectedDigest.byteLength ||
      !timingSafeEqual(actualDigest, expectedDigest)
    ) {
      lastInvalidEntryByArtifact.set(artifact, {
        canonicalPath,
        identity: captureEntryIdentity(stats)
      })
      return { ok: false, reason: 'hash-mismatch' }
    }
    return { ok: true, artifact }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'read-failed' }
  }
}

/** Evicts the exact invalid entry previously observed for a tracked recovery artifact if ownership still holds. */
export async function evictInvalidTrackedLinuxPackageArtifact(
  artifact: LinuxPackageArtifact,
  canMutate: () => boolean
): Promise<boolean> {
  const recorded = lastInvalidEntryByArtifact.get(artifact)
  if (!recorded) {
    return false
  }
  return removeCachedLinuxPackageArtifact(
    { packageType: artifact.packageType, path: recorded.canonicalPath },
    { canMutate, expectedEntry: recorded.identity }
  )
}

/** Verifies any cached `.deb`/`.rpm` before download so damaged files are evicted while intact packages stay reusable. */
export async function prepareLinuxPackageCacheForDownload(
  version: string,
  autoUpdater?: unknown,
  options?: PrepareLinuxPackageCacheOptions
): Promise<PrepareLinuxPackageCacheResult> {
  return prepareLinuxPackageCacheForDownloadWithRetained({
    version,
    autoUpdater,
    retained: lastCachedArtifact,
    signal: options?.signal
  })
}

function runValidation(artifact: LinuxPackageArtifact): Promise<ValidationResult> {
  const inFlight = inFlightValidations.get(artifact)
  if (inFlight) {
    return inFlight
  }
  const promise: Promise<ValidationResult> = validateArtifact(artifact).finally(() => {
    if (inFlightValidations.get(artifact) === promise) {
      inFlightValidations.delete(artifact)
    }
  })
  inFlightValidations.set(artifact, promise)
  return promise
}

/** Release-metadata integrity only; a same-user process can still replace the file after validation. */
async function validateTrackedArtifact(
  recovery: LinuxPackageInstallRecovery
): Promise<ValidationResult> {
  const artifact = trackedArtifact
  if (
    !artifact ||
    artifact.version !== recovery.version ||
    artifact.packageType !== recovery.packageType
  ) {
    return { ok: false, reason: 'missing' }
  }
  return runValidation(artifact)
}

export async function resolveLinuxPackageInstallInstructions(
  recovery: LinuxPackageInstallRecovery
): Promise<LinuxPackageInstructionsResult> {
  const validation = await validateTrackedArtifact(recovery)
  if (!validation.ok) {
    return validation
  }
  const { artifact } = validation
  const command = buildLinuxPackageInstallCommand(artifact.packageType, artifact.path)
  if (!command.ok) {
    return command
  }
  return {
    ok: true,
    command: command.command,
    packageFileName: path.basename(artifact.path)
  }
}

export async function resolveLinuxPackageRevealTarget(
  recovery: LinuxPackageInstallRecovery
): Promise<LinuxPackageRevealResult> {
  const validation = await validateTrackedArtifact(recovery)
  if (!validation.ok) {
    return validation
  }
  return { ok: true, path: validation.artifact.path }
}
