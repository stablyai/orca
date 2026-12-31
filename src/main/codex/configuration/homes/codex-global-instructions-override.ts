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
  assertManagedOverrideMatches,
  CodexGlobalInstructionsOverrideError,
  isCodexGlobalInstructionsOverrideError,
  isPathWithinDirectory,
  probeAsync,
  readGlobalOverrideSource,
  resolveSafeManagedHomeRealPath,
  sameNormalizedPath,
  shortSha,
  wrapManagedFsError,
  type CodexGlobalInstructionsOverrideVerificationResult,
  type GlobalOverrideSource
} from './codex-global-instructions-override-source'
import {
  cleanupRemovedManagedOverrideBestEffort,
  inspectSafeOverrideMarker,
  isOrcaOwnedLink,
  materializeManagedOverride,
  RESOURCE_COPIES_DIR,
  withManagedHomeOverrideLock,
  type MarkerInspection
} from './codex-global-instructions-override-io'

export { CodexGlobalInstructionsOverrideError, isCodexGlobalInstructionsOverrideError }

export function isCodexGlobalInstructionsOverrideRequired(
  settings:
    | Partial<Pick<GlobalSettings, 'codexRequireGlobalInstructionsOverride'>>
    | null
    | undefined
): boolean {
  return settings?.codexRequireGlobalInstructionsOverride === true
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
  let linkTarget: string
  try {
    linkTarget = await readlink(managedOverridePath)
  } catch (error) {
    throw wrapManagedFsError({ error, source, managedOverridePath, action: 'read symlink' })
  }
  if (markerInfo.safe && isOrcaOwnedLink(linkTarget, markerInfo.marker)) {
    try {
      await unlink(managedOverridePath)
    } catch (error) {
      throw wrapManagedFsError({ error, source, managedOverridePath, action: 'retire stale link' })
    }
    await rm(
      getResourceCopyMarkerPath(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY),
      { force: true }
    ).catch(() => {})
    let outcome: 'published' | 'appeared'
    try {
      outcome = await materializeManagedOverride({
        managedHomeRealPath,
        managedOverridePath,
        source,
        preferCopy,
        previousMarkerRawText: null,
        allowReplaceExisting: false
      })
    } catch (error) {
      throw wrapManagedFsError({ error, source, managedOverridePath, action: 'refresh link' })
    }
    if (outcome === 'appeared') {
      return inspectAndVerifyManagedHome({
        managedHomeRealPath,
        managedOverridePath,
        source,
        preferCopy,
        allowMissingPublish: false
      })
    }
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
  let actualBytes: Buffer
  try {
    actualBytes = await readFile(managedOverridePath)
  } catch (error) {
    throw wrapManagedFsError({
      error,
      source,
      managedOverridePath,
      action: 'read managed override'
    })
  }
  const actualSha256 = hashCopiedResourceContents(actualBytes)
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
      allowReplaceExisting: true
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
  let outcome: 'published' | 'appeared'
  try {
    outcome = await materializeManagedOverride({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy,
      previousMarkerRawText: markerInfo.rawText,
      allowReplaceExisting: false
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
  if (outcome === 'appeared') {
    return inspectAndVerifyManagedHome({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy,
      allowMissingPublish: false
    })
  }
  return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
}

async function inspectAndVerifyManagedHome(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  preferCopy: boolean
  allowMissingPublish: boolean
}): Promise<CodexGlobalInstructionsOverrideVerificationResult> {
  const { managedHomeRealPath, managedOverridePath, source, preferCopy, allowMissingPublish } = args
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
  if (targetProbe.kind === 'absent') {
    if (!allowMissingPublish) {
      return assertManagedOverrideMatches({ managedHomeRealPath, managedOverridePath, source })
    }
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
  const managedHomeRealPath = await resolveSafeManagedHomeRealPath(options.managedHomePath, source)
  let sourceHomeRealPath: string
  try {
    sourceHomeRealPath = await realpath(source.sourceHomePath)
  } catch (error) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unreadable-global-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath: join(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY),
      expectedSha256: source.sha256,
      cause: error,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} home at ${source.sourceHomePath} could not be resolved (${errorMessage(error)}).`
    })
  }
  if (sameNormalizedPath(managedHomeRealPath, sourceHomeRealPath)) {
    return { sha256: source.sha256, systemOverridePath: source.systemOverridePath }
  }
  const managedOverridePath = join(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  return withManagedHomeOverrideLock(managedHomeRealPath, () =>
    inspectAndVerifyManagedHome({
      managedHomeRealPath,
      managedOverridePath,
      source,
      preferCopy: options.preferCopy === true,
      allowMissingPublish: true
    })
  )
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
  const { managedHomePath } = options
  if (managedHomePath === null) {
    return
  }
  try {
    await verifyCodexGlobalInstructionsOverrideForLaunch(options)
  } catch (error) {
    if (
      isCodexGlobalInstructionsOverrideError(error) &&
      error.reason === 'missing-global-override'
    ) {
      const homeProbe = await probeAsync(() => lstat(managedHomePath))
      if (
        homeProbe.kind === 'present' &&
        !homeProbe.value.isSymbolicLink() &&
        homeProbe.value.isDirectory()
      ) {
        const managedHomeRealPath = await realpath(managedHomePath).catch(() => null)
        if (managedHomeRealPath) {
          await cleanupRemovedManagedOverrideBestEffort(managedHomeRealPath)
        }
      }
    }
  }
}
