import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { linkTargetsMatch } from './codex-home-link-target'
import {
  CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY,
  getSystemCodexHomePath,
  getUserCodexHomeOverride,
  isOrcaCodexHome
} from './codex-home-path-resolution'
import {
  getResourceCopyMarkerPath,
  hashCopiedResourceContents,
  parseCopiedResourceMarker,
  type CopiedResourceMarker
} from './codex-managed-home-resource-copy-marker'

export const RESOURCE_COPIES_DIR = '.orca-resource-copies'
const WINDOWS_RENAME_RETRY_DELAYS_MS = [15, 30, 60] as const

type CodexGlobalInstructionsOverrideFailureReason =
  | 'missing-global-override'
  | 'unreadable-global-override'
  | 'account-conflict'
  | 'stale-managed-override'
  | 'unsafe-symlink'

export class CodexGlobalInstructionsOverrideError extends Error {
  readonly reason: CodexGlobalInstructionsOverrideFailureReason
  readonly systemOverridePath: string
  readonly managedOverridePath?: string
  readonly expectedSha256?: string
  readonly actualSha256?: string

  constructor(args: {
    reason: CodexGlobalInstructionsOverrideFailureReason
    message: string
    systemOverridePath: string
    managedOverridePath?: string
    expectedSha256?: string
    actualSha256?: string
    cause?: unknown
  }) {
    super(args.message, args.cause === undefined ? undefined : { cause: args.cause })
    this.name = 'CodexGlobalInstructionsOverrideError'
    this.reason = args.reason
    this.systemOverridePath = args.systemOverridePath
    this.managedOverridePath = args.managedOverridePath
    this.expectedSha256 = args.expectedSha256
    this.actualSha256 = args.actualSha256
  }
}

const VALID_FAILURE_REASONS: ReadonlySet<string> = new Set([
  'missing-global-override',
  'unreadable-global-override',
  'account-conflict',
  'stale-managed-override',
  'unsafe-symlink'
])

export function isCodexGlobalInstructionsOverrideError(
  error: unknown
): error is CodexGlobalInstructionsOverrideError {
  if (error instanceof CodexGlobalInstructionsOverrideError) {
    return true
  }
  return (
    error instanceof Error &&
    error.name === 'CodexGlobalInstructionsOverrideError' &&
    'reason' in error &&
    typeof error.reason === 'string' &&
    VALID_FAILURE_REASONS.has(error.reason)
  )
}

type PathProbe<T> =
  | { kind: 'present'; value: T }
  | { kind: 'absent' }
  | { kind: 'error'; error: unknown }

export type GlobalOverrideSource = {
  sourceHomePath: string
  systemOverridePath: string
  systemOverrideRealPath: string
  bytes: Buffer
  sha256: string
}

export type MarkerInspection = {
  safe: boolean
  marker: CopiedResourceMarker | null
  rawText: string | null
}

export function shortSha(digest: string): string {
  return digest.slice(0, 12)
}

export function sameNormalizedPath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

export function isPathWithinDirectory(candidateRealPath: string, rootRealPath: string): boolean {
  const rel = relative(
    normalizeRuntimePathForComparison(rootRealPath),
    normalizeRuntimePathForComparison(candidateRealPath)
  )
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export async function probeAsync<T>(read: () => Promise<T>): Promise<PathProbe<T>> {
  try {
    return { kind: 'present', value: await read() }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'error', error }
  }
}

function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error)) {
    return false
  }
  return error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES'
}

async function renameWithWindowsRetryAsync(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const delay = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || !isTransientWindowsRenameError(error)) {
        throw error
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delay))
    }
  }
}

async function hasManagedHomeMarkerAsync(folder: string): Promise<'present' | 'absent' | 'error'> {
  const checks = await Promise.all(
    [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER].map((name) =>
      probeAsync(() => lstat(join(folder, name)))
    )
  )
  if (checks.some((check) => check.kind === 'present')) {
    return 'present'
  }
  return checks.some((check) => check.kind === 'error') ? 'error' : 'absent'
}

async function resolveGlobalOverrideHomeAsync(
  explicitSystemHomePath?: string
): Promise<
  { kind: 'resolved'; homePath: string } | { kind: 'unreadable'; path: string; error: unknown }
> {
  if (explicitSystemHomePath) {
    return { kind: 'resolved', homePath: explicitSystemHomePath }
  }
  const systemHomePath = getSystemCodexHomePath()
  const userHome = getUserCodexHomeOverride()
  if (!userHome) {
    return { kind: 'resolved', homePath: systemHomePath }
  }
  const candidateFile = join(userHome, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  const [realHome, realFile, realSystemFile] = await Promise.all([
    probeAsync(() => realpath(userHome)),
    probeAsync(() => realpath(candidateFile)),
    probeAsync(() => realpath(join(systemHomePath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)))
  ])
  if (realFile.kind === 'absent') {
    return { kind: 'resolved', homePath: systemHomePath }
  }
  if (realFile.kind === 'error') {
    return { kind: 'unreadable', path: candidateFile, error: realFile.error }
  }
  if (realHome.kind !== 'present') {
    return realHome.kind === 'absent'
      ? { kind: 'resolved', homePath: systemHomePath }
      : { kind: 'unreadable', path: candidateFile, error: realHome.error }
  }
  const folders = [realHome.value, dirname(realFile.value)]
  const [fileStat, ...markerStates] = await Promise.all([
    probeAsync(() => stat(realFile.value)),
    ...folders.map((folder) => hasManagedHomeMarkerAsync(folder))
  ])
  if (
    (fileStat.kind === 'present' && !fileStat.value.isFile()) ||
    folders.some(isOrcaCodexHome) ||
    markerStates.includes('present') ||
    (realSystemFile.kind === 'present' && sameNormalizedPath(realSystemFile.value, realFile.value))
  ) {
    return { kind: 'resolved', homePath: systemHomePath }
  }
  if (fileStat.kind === 'error' || markerStates.includes('error')) {
    return {
      kind: 'unreadable',
      path: candidateFile,
      error: fileStat.kind === 'error' ? fileStat.error : new Error('Could not verify home markers')
    }
  }
  return { kind: 'resolved', homePath: userHome }
}

export async function readGlobalOverrideSource(
  explicitSystemHomePath?: string
): Promise<GlobalOverrideSource> {
  const resolved = await resolveGlobalOverrideHomeAsync(explicitSystemHomePath)
  if (resolved.kind === 'unreadable') {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unreadable-global-override',
      systemOverridePath: resolved.path,
      cause: resolved.error,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${resolved.path} could not be read (${errorMessage(resolved.error)}).`
    })
  }
  const systemOverridePath = join(resolved.homePath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  const fileProbe = await probeAsync(() => stat(systemOverridePath))
  if (fileProbe.kind === 'absent' || (fileProbe.kind === 'present' && !fileProbe.value.isFile())) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'missing-global-override',
      systemOverridePath,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} is required by Orca settings, but no regular file exists at ${systemOverridePath}.`
    })
  }
  if (fileProbe.kind === 'error') {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unreadable-global-override',
      systemOverridePath,
      cause: fileProbe.error,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${systemOverridePath} could not be read (${errorMessage(fileProbe.error)}).`
    })
  }
  try {
    const systemOverrideRealPath = await realpath(systemOverridePath)
    const sourceDir = dirname(systemOverrideRealPath)
    if (isOrcaCodexHome(sourceDir) || (await hasManagedHomeMarkerAsync(sourceDir)) === 'present') {
      throw new CodexGlobalInstructionsOverrideError({
        reason: 'unsafe-symlink',
        systemOverridePath,
        message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${systemOverridePath} points into an Orca-managed account home.`
      })
    }
    const bytes = await readFile(systemOverridePath)
    return {
      sourceHomePath: resolved.homePath,
      systemOverridePath,
      systemOverrideRealPath,
      bytes,
      sha256: hashCopiedResourceContents(bytes)
    }
  } catch (error) {
    if (isCodexGlobalInstructionsOverrideError(error)) {
      throw error
    }
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unreadable-global-override',
      systemOverridePath,
      cause: error,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${systemOverridePath} could not be read (${errorMessage(error)}).`
    })
  }
}

export async function inspectSafeOverrideMarker(
  managedHomeRealPath: string
): Promise<MarkerInspection> {
  const dirPath = join(managedHomeRealPath, RESOURCE_COPIES_DIR)
  const dirProbe = await probeAsync(() => lstat(dirPath))
  if (dirProbe.kind === 'absent') {
    return { safe: true, marker: null, rawText: null }
  }
  if (
    dirProbe.kind !== 'present' ||
    dirProbe.value.isSymbolicLink() ||
    !dirProbe.value.isDirectory()
  ) {
    return { safe: false, marker: null, rawText: null }
  }
  const dirReal = await probeAsync(() => realpath(dirPath))
  if (dirReal.kind !== 'present' || !isPathWithinDirectory(dirReal.value, managedHomeRealPath)) {
    return { safe: false, marker: null, rawText: null }
  }
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  const markerProbe = await probeAsync(() => lstat(markerPath))
  if (markerProbe.kind === 'absent') {
    return { safe: true, marker: null, rawText: null }
  }
  if (
    markerProbe.kind !== 'present' ||
    markerProbe.value.isSymbolicLink() ||
    !markerProbe.value.isFile()
  ) {
    return { safe: false, marker: null, rawText: null }
  }
  const textProbe = await probeAsync(() => readFile(markerPath, 'utf-8'))
  if (textProbe.kind !== 'present') {
    return { safe: true, marker: null, rawText: null }
  }
  return {
    safe: true,
    marker: parseCopiedResourceMarker(textProbe.value),
    rawText: textProbe.value
  }
}

async function writeMarkerAtomicallyAsync(
  managedHomeRealPath: string,
  marker: CopiedResourceMarker
): Promise<void> {
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  const dirPath = dirname(markerPath)
  await mkdir(dirPath, { recursive: true })
  const dirStat = await lstat(dirPath)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Unsafe marker directory at ${dirPath}`)
  }
  const tempPath = join(
    dirPath,
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-tmp-${randomUUID()}`
  )
  const payload = `${JSON.stringify(marker, null, 2)}\n`
  try {
    await writeFile(tempPath, payload, { mode: 0o600, flag: 'wx' })
    await renameWithWindowsRetryAsync(tempPath, markerPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

async function restorePreviousMarkerAsync(
  managedHomeRealPath: string,
  previousRawText: string | null
): Promise<void> {
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  if (previousRawText === null) {
    await rm(markerPath, { force: true }).catch(() => {})
    return
  }
  const tempPath = join(
    dirname(markerPath),
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-restore-${randomUUID()}`
  )
  try {
    await writeFile(tempPath, previousRawText, { mode: 0o600, flag: 'wx' })
    await renameWithWindowsRetryAsync(tempPath, markerPath)
  } catch {
    await unlink(tempPath).catch(() => {})
  }
}

async function writeAtomicManagedOverrideCopy(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  previousMarkerRawText: string | null
}): Promise<void> {
  const tempPath = join(
    args.managedHomeRealPath,
    `.${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY}.orca-tmp-${randomUUID()}`
  )
  let markerUpdated = false
  try {
    await writeFile(tempPath, args.source.bytes, { flag: 'wx' })
    await writeMarkerAtomicallyAsync(args.managedHomeRealPath, {
      sourcePath: args.source.systemOverridePath,
      contentHash: args.source.sha256
    })
    markerUpdated = true
    await renameWithWindowsRetryAsync(tempPath, args.managedOverridePath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    if (markerUpdated) {
      await restorePreviousMarkerAsync(args.managedHomeRealPath, args.previousMarkerRawText)
    }
    throw error
  }
}

export async function materializeManagedOverride(args: {
  managedHomeRealPath: string
  managedOverridePath: string
  source: GlobalOverrideSource
  preferCopy: boolean
  previousMarkerRawText: string | null
  forceCopy: boolean
}): Promise<void> {
  if (!args.preferCopy && !args.forceCopy) {
    const recordLink = !sameNormalizedPath(args.source.sourceHomePath, getSystemCodexHomePath())
    try {
      if (recordLink) {
        await writeMarkerAtomicallyAsync(args.managedHomeRealPath, {
          sourcePath: args.source.systemOverridePath,
          isLink: true
        })
      }
      await symlink(args.source.systemOverridePath, args.managedOverridePath)
      return
    } catch {
      if (recordLink) {
        await restorePreviousMarkerAsync(args.managedHomeRealPath, args.previousMarkerRawText)
      }
    }
  }
  await writeAtomicManagedOverrideCopy({
    managedHomeRealPath: args.managedHomeRealPath,
    managedOverridePath: args.managedOverridePath,
    source: args.source,
    previousMarkerRawText: args.previousMarkerRawText
  })
}

export function isOrcaOwnedLink(linkTarget: string, marker: CopiedResourceMarker | null): boolean {
  if (marker?.isLink && linkTargetsMatch(linkTarget, marker.sourcePath)) {
    return true
  }
  return linkTargetsMatch(
    linkTarget,
    join(getSystemCodexHomePath(), CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  )
}

export async function cleanupRemovedManagedOverrideBestEffort(
  managedHomeRealPath: string
): Promise<void> {
  const managedOverridePath = join(managedHomeRealPath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  const markerInfo = await inspectSafeOverrideMarker(managedHomeRealPath)
  if (!markerInfo.safe) {
    return
  }
  const targetProbe = await probeAsync(() => lstat(managedOverridePath))
  if (targetProbe.kind !== 'present') {
    return
  }
  const markerPath = getResourceCopyMarkerPath(
    managedHomeRealPath,
    CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  )
  if (targetProbe.value.isSymbolicLink()) {
    const linkTarget = await readlink(managedOverridePath).catch(() => null)
    if (linkTarget !== null && isOrcaOwnedLink(linkTarget, markerInfo.marker)) {
      await unlink(managedOverridePath).catch(() => {})
      await rm(markerPath, { force: true }).catch(() => {})
    }
    return
  }
  if (
    targetProbe.value.isFile() &&
    markerInfo.marker &&
    !markerInfo.marker.isLink &&
    typeof markerInfo.marker.contentHash === 'string'
  ) {
    const bytes = await readFile(managedOverridePath).catch(() => null)
    if (bytes && hashCopiedResourceContents(bytes) === markerInfo.marker.contentHash) {
      await unlink(managedOverridePath).catch(() => {})
      await rm(markerPath, { force: true }).catch(() => {})
    }
  }
}
