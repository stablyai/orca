import { lstat, readFile, readlink, realpath, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY } from './codex-home-path-resolution'
import {
  getResourceCopyMarkerPath,
  hashCopiedResourceContents
} from './codex-managed-home-resource-copy-marker'
import {
  cleanupRemovedManagedOverrideBestEffort,
  CodexGlobalInstructionsOverrideError,
  inspectSafeOverrideMarker,
  isCodexGlobalInstructionsOverrideError,
  isOrcaOwnedLink,
  isPathWithinDirectory,
  materializeManagedOverride,
  probeAsync,
  readGlobalOverrideSource,
  RESOURCE_COPIES_DIR,
  sameNormalizedPath,
  shortSha,
  type GlobalOverrideSource,
  type MarkerInspection
} from './codex-global-instructions-override-io'

export { CodexGlobalInstructionsOverrideError, isCodexGlobalInstructionsOverrideError }

type CodexGlobalInstructionsOverrideVerificationResult = {
  sha256: string
  systemOverridePath: string
}

export function isCodexGlobalInstructionsOverrideRequired(
  settings:
    | Partial<Pick<GlobalSettings, 'codexRequireGlobalInstructionsOverride'>>
    | null
    | undefined
): boolean {
  return settings?.codexRequireGlobalInstructionsOverride === true
}

async function resolveSafeManagedHomeRealPath(
  managedHomePath: string,
  systemOverridePath: string
): Promise<string> {
  const homeProbe = await probeAsync(() => lstat(managedHomePath))
  if (
    homeProbe.kind !== 'present' ||
    homeProbe.value.isSymbolicLink() ||
    !homeProbe.value.isDirectory()
  ) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath,
      managedOverridePath: join(managedHomePath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY),
      message: `Codex launch stopped: managed Codex home directory ${managedHomePath} is unavailable or unsafe for ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} verification.`
    })
  }
  return realpath(managedHomePath)
}

async function assertManagedOverrideMatches(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const { managedHomeRealPath, managedOverridePath, source } = args
  const targetProbe = await probeAsync(() => lstat(managedOverridePath))
  if (targetProbe.kind !== 'present') {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} is missing after refresh (expected sha256:${shortSha(source.sha256)} from ${source.systemOverridePath}).`
    })
  }
  if (targetProbe.value.isSymbolicLink()) {
    const targetReal = await probeAsync(() => realpath(managedOverridePath))
    if (
      targetReal.kind !== 'present' ||
      !sameNormalizedPath(targetReal.value, source.systemOverrideRealPath)
    ) {
      throw new CodexGlobalInstructionsOverrideError({
        reason: 'unsafe-symlink',
        systemOverridePath: source.systemOverridePath,
        managedOverridePath,
        expectedSha256: source.sha256,
        message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} is a symlink that does not point to ${source.systemOverridePath}. Orca preserved it untouched.`
      })
    }
  } else if (!targetProbe.value.isFile()) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'account-conflict',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} is not a regular file. Orca preserved it untouched.`
    })
  } else if (!isPathWithinDirectory(await realpath(managedOverridePath), managedHomeRealPath)) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unsafe-symlink',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} resolves outside the managed home.`
    })
  }
  const [actualBytes, currentSystemBytes] = await Promise.all([
    readFile(managedOverridePath),
    readFile(source.systemOverridePath)
  ])
  const actualSha256 = hashCopiedResourceContents(actualBytes)
  const currentSystemSha256 = hashCopiedResourceContents(currentSystemBytes)
  if (actualSha256 !== currentSystemSha256 || actualSha256 !== source.sha256) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: currentSystemSha256,
      actualSha256,
      message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} (sha256:${shortSha(actualSha256)}) is stale compared to global ${source.systemOverridePath} (sha256:${shortSha(currentSystemSha256)}).`
    })
  }
  return { sha256: currentSystemSha256, systemOverridePath: source.systemOverridePath }
}

async function handleManagedSymlinkOverride(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  markerInfo: MarkerInspection
  preferCopy: boolean
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const { managedHomeRealPath, managedOverridePath, source, markerInfo, preferCopy } = args
  const targetReal = await probeAsync(() => realpath(managedOverridePath))
  if (
    targetReal.kind === 'present' &&
    sameNormalizedPath(targetReal.value, source.systemOverrideRealPath)
  ) {
    return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
  }
  const linkTarget = await readlink(managedOverridePath)
  if (markerInfo.safe && isOrcaOwnedLink(linkTarget, markerInfo.marker)) {
    await unlink(managedOverridePath)
    await rm(
      getResourceCopyMarkerPath(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY),
      { force: true }
    ).catch(() => {})
    await materializeManagedOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy,
      previousMarkerRawText: null,
      forceCopy: false
    })
    return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
  }
  const escapesHome =
    targetReal.kind !== 'present' || !isPathWithinDirectory(targetReal.value, managedHomeRealPath)
  throw new CodexGlobalInstructionsOverrideError({
    reason: escapesHome ? 'unsafe-symlink' : 'account-conflict',
    systemOverridePath: source.systemOverridePath,
    managedOverridePath,
    expectedSha256: source.sha256,
    message: escapesHome
      ? `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} is an unmanaged symlink pointing outside the managed home or to a missing target. Orca preserved it untouched.`
      : `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} is an unmanaged symlink conflicting with global ${source.systemOverridePath}. Orca preserved it untouched.`
  })
}

async function handleManagedFileOverride(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  markerInfo: MarkerInspection
  preferCopy: boolean
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const { managedHomeRealPath, managedOverridePath, source, markerInfo, preferCopy } = args
  const actualSha256 = hashCopiedResourceContents(await readFile(managedOverridePath))
  if (actualSha256 === source.sha256) {
    return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
  }
  const isUntouchedOrcaCopy =
    markerInfo.safe &&
    markerInfo.marker !== null &&
    !markerInfo.marker.isLink &&
    markerInfo.marker.contentHash === actualSha256
  if (!isUntouchedOrcaCopy) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'account-conflict',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      actualSha256,
      message: `Codex launch stopped: managed Codex home has its own ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} (sha256:${shortSha(actualSha256)}) that differs from global ${source.systemOverridePath} (sha256:${shortSha(source.sha256)}). Orca preserved the account file untouched; remove or reconcile it, or turn off Require current Codex AGENTS.override.md in Settings > Agents.`
    })
  }
  try {
    await materializeManagedOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy,
      previousMarkerRawText: markerInfo.rawText,
      forceCopy: true
    })
  } catch (error) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      actualSha256,
      cause: error,
      message: `Codex launch stopped: failed to refresh stale ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} (sha256:${shortSha(actualSha256)}) to match global ${source.systemOverridePath} (sha256:${shortSha(source.sha256)}): ${errorMessage(error)}.`
    })
  }
  return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
}

async function handleMissingManagedOverride(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  markerInfo: MarkerInspection
  preferCopy: boolean
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const { managedHomeRealPath, managedOverridePath, source, markerInfo, preferCopy } = args
  if (!markerInfo.safe) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unsafe-symlink',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath: join(managedHomeRealPath, RESOURCE_COPIES_DIR),
      expectedSha256: source.sha256,
      message: `Codex launch stopped: managed home mirror metadata under ${join(managedHomeRealPath, RESOURCE_COPIES_DIR)} is an unsafe symlink or non-directory. Orca preserved it untouched.`
    })
  }
  try {
    await materializeManagedOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy,
      previousMarkerRawText: markerInfo.rawText,
      forceCopy: false
    })
  } catch (error) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      cause: error,
      message: `Codex launch stopped: failed to mirror global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} into ${managedOverridePath} (${errorMessage(error)}).`
    })
  }
  return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
}

/**
 * Strictly verifies that the global AGENTS.override.md exists and matches the target managed
 * home's effective AGENTS.override.md by exact byte-level SHA-256 before Codex starts.
 */
export async function verifyCodexGlobalInstructionsOverrideForLaunch(options: {
  managedHomePath: string | null
  systemHomePath?: string
  preferCopy?: boolean
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const source = await readGlobalOverrideSource(options.systemHomePath)
  if (options.managedHomePath === null) {
    return { sha256: source.sha256, systemOverridePath: source.systemOverridePath }
  }
  const managedHomeRealPath = await resolveSafeManagedHomeRealPath(
    options.managedHomePath,
    source.systemOverridePath
  )
  const sourceHomeRealPath = await realpath(source.sourceHomePath)
  if (sameNormalizedPath(managedHomeRealPath, sourceHomeRealPath)) {
    return { sha256: source.sha256, systemOverridePath: source.systemOverridePath }
  }
  const managedOverridePath = join(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  const markerInfo = await inspectSafeOverrideMarker(managedHomeRealPath)
  const targetProbe = await probeAsync(() => lstat(managedOverridePath))
  if (targetProbe.kind === 'error') {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      cause: targetProbe.error,
      message: `Codex launch stopped: could not inspect ${managedOverridePath} (${errorMessage(targetProbe.error)}).`
    })
  }
  const preferCopy = options.preferCopy === true
  if (targetProbe.kind === 'absent') {
    return handleMissingManagedOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      markerInfo,
      preferCopy
    })
  }
  if (targetProbe.value.isSymbolicLink()) {
    return handleManagedSymlinkOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      markerInfo,
      preferCopy
    })
  }
  if (!targetProbe.value.isFile()) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'account-conflict',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      message: `Codex launch stopped: managed Codex home has a non-file ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} entry at ${managedOverridePath} that conflicts with global ${source.systemOverridePath}. Orca preserved it untouched.`
    })
  }
  return handleManagedFileOverride({
    managedHomeRealPath,
    managedOverridePath,
    source,
    markerInfo,
    preferCopy
  })
}

/**
 * Mirrors AGENTS.override.md best-effort when `requireCurrent` is false, or enforces strict
 * SHA-256 verification when `requireCurrent` is true.
 */
export async function syncAndVerifyCodexGlobalInstructionsOverrideForLaunch(options: {
  managedHomePath: string | null
  systemHomePath?: string
  preferCopy?: boolean
  requireCurrent: boolean
}): Promise<void> {
  if (options.requireCurrent) {
    await verifyCodexGlobalInstructionsOverrideForLaunch(options)
    return
  }
  if (options.managedHomePath === null) {
    return
  }
  try {
    await verifyCodexGlobalInstructionsOverrideForLaunch(options)
  } catch (error) {
    if (
      isCodexGlobalInstructionsOverrideError(error) &&
      error.reason === 'missing-global-override'
    ) {
      const homeProbe = await probeAsync(() => lstat(options.managedHomePath!))
      if (
        homeProbe.kind === 'present' &&
        !homeProbe.value.isSymbolicLink() &&
        homeProbe.value.isDirectory()
      ) {
        const managedHomeRealPath = await realpath(options.managedHomePath).catch(() => null)
        if (managedHomeRealPath) {
          await cleanupRemovedManagedOverrideBestEffort(managedHomeRealPath)
        }
      }
    }
  }
}
