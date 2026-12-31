import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import {
  CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY,
  getSystemCodexHomePath,
  getUserCodexHomeOverride,
  isOrcaCodexHome
} from './codex-home-path-resolution'
import { hashCopiedResourceContents } from './codex-managed-home-resource-copy-marker'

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

export type CodexGlobalInstructionsOverrideVerificationResult = {
  sha256: string
  systemOverridePath: string
}

export function wrapManagedFsError(args: {
  error: unknown
  source: GlobalOverrideSource
  managedOverridePath: string
  action: string
}): CodexGlobalInstructionsOverrideError {
  if (isCodexGlobalInstructionsOverrideError(args.error)) {
    return args.error
  }
  return new CodexGlobalInstructionsOverrideError({
    reason: 'stale-managed-override',
    systemOverridePath: args.source.systemOverridePath,
    managedOverridePath: args.managedOverridePath,
    expectedSha256: args.source.sha256,
    cause: args.error,
    message: `Codex launch stopped: failed to ${args.action} ${args.managedOverridePath} (${errorMessage(args.error)}).`
  })
}

export async function resolveSafeManagedHomeRealPath(
  managedHomePath: string,
  source: GlobalOverrideSource
): Promise<string> {
  const managedOverridePath = join(managedHomePath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
  const homeProbe = await probeAsync(() => lstat(managedHomePath))
  if (
    homeProbe.kind !== 'present' ||
    homeProbe.value.isSymbolicLink() ||
    !homeProbe.value.isDirectory()
  ) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'stale-managed-override',
      systemOverridePath: source.systemOverridePath,
      managedOverridePath,
      expectedSha256: source.sha256,
      cause: homeProbe.kind === 'error' ? homeProbe.error : undefined,
      message: `Codex launch stopped: managed Codex home directory ${managedHomePath} is unavailable or unsafe for ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} verification.`
    })
  }
  try {
    return await realpath(managedHomePath)
  } catch (error) {
    throw wrapManagedFsError({ error, source, managedOverridePath, action: 'resolve managed home' })
  }
}

async function readManagedAndSystemBytes(args: {
  managedOverridePath: string
  source: GlobalOverrideSource
}): Promise<{ actualBytes: Buffer; currentSystemBytes: Buffer }> {
  let actualBytes: Buffer
  try {
    actualBytes = await readFile(args.managedOverridePath)
  } catch (error) {
    throw wrapManagedFsError({
      error,
      source: args.source,
      managedOverridePath: args.managedOverridePath,
      action: 'read managed override'
    })
  }
  let currentSystemBytes: Buffer
  try {
    currentSystemBytes = await readFile(args.source.systemOverridePath)
  } catch (error) {
    throw new CodexGlobalInstructionsOverrideError({
      reason: 'unreadable-global-override',
      systemOverridePath: args.source.systemOverridePath,
      managedOverridePath: args.managedOverridePath,
      expectedSha256: args.source.sha256,
      cause: error,
      message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${args.source.systemOverridePath} could not be read (${errorMessage(error)}).`
    })
  }
  return { actualBytes, currentSystemBytes }
}

export async function assertManagedOverrideMatches(args: {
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
      cause: targetProbe.kind === 'error' ? targetProbe.error : undefined,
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
  } else {
    let targetReal: string
    try {
      targetReal = await realpath(managedOverridePath)
    } catch (error) {
      throw wrapManagedFsError({ error, source, managedOverridePath, action: 'resolve' })
    }
    if (!isPathWithinDirectory(targetReal, managedHomeRealPath)) {
      throw new CodexGlobalInstructionsOverrideError({
        reason: 'unsafe-symlink',
        systemOverridePath: source.systemOverridePath,
        managedOverridePath,
        expectedSha256: source.sha256,
        message: `Codex launch stopped: managed home ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} at ${managedOverridePath} resolves outside the managed home.`
      })
    }
  }
  const { actualBytes, currentSystemBytes } = await readManagedAndSystemBytes({
    managedOverridePath,
    source
  })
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
