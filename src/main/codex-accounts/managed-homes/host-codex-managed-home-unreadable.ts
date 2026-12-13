import { lstat, mkdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'

export type ManagedCodexHomeUnavailabilityReason = 'temporarily-locked' | 'unreadable-for-user'

export const MISSING_MANAGED_HOME_MESSAGE = 'Managed Codex home directory does not exist on disk.'
export const MANAGED_HOME_UNREADABLE_FOR_USER_MESSAGE =
  "This account's Codex sign-in cannot be read for this user. Sign in again."
export const MANAGED_HOME_MARKER = '.orca-managed-home'

export type WindowsPermissionRetryOptions = {
  retries?: number
  delayMs?: number
  platform?: NodeJS.Platform
  sleep?: (ms: number) => Promise<void>
}

export type CreatedHostReauthHome = {
  managedHomePath: string
  accountDirPath: string
  createdAccountDir: boolean
  createdHomeDir: boolean
}

/** Thrown for a proven trust failure; safe to clear selection on. */
export class UntrustedManagedCodexHomeError extends Error {}

/** Refuse the operation while preserving selection, credentials and home directories. */
export class ManagedCodexHomeTemporarilyUnavailableError extends Error {
  constructor(
    message = 'Codex account files are temporarily locked. Retry in a moment.',
    options?: { cause?: unknown }
  ) {
    super(message, options)
  }
}

/** Extends TemporarilyUnavailableError so non-destructive refusal guards preserve state. */
export class ManagedCodexHomeUnreadableForUserError extends ManagedCodexHomeTemporarilyUnavailableError {
  constructor(message = MANAGED_HOME_UNREADABLE_FOR_USER_MESSAGE, options?: { cause?: unknown }) {
    super(message, options)
  }
}

/** Wraps read failures from `~/.codex` so retry paths never escalate them into managed sign-in errors. */
export class SystemCodexHomeReadError extends Error {
  constructor(cause: unknown) {
    super('System Codex home could not be read.', { cause })
  }
}

export function createManagedCodexHomeUnavailableError(
  reason: ManagedCodexHomeUnavailabilityReason,
  options?: { cause?: unknown }
): ManagedCodexHomeTemporarilyUnavailableError {
  return reason === 'unreadable-for-user'
    ? new ManagedCodexHomeUnreadableForUserError(undefined, options)
    : new ManagedCodexHomeTemporarilyUnavailableError(undefined, options)
}

export function readErrnoCode(value: unknown): string | undefined {
  return typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string'
    ? value.code
    : undefined
}

export function isManagedCodexHomePermissionDeniedError(
  error: unknown,
  platform: NodeJS.Platform = process.platform
): boolean {
  const code = readErrnoCode(error)
  // On Windows, transient file rotation can briefly raise EPERM; confirm persistence via bounded retries.
  return code === 'EACCES' || (platform !== 'win32' && code === 'EPERM')
}

export function isWindowsEpermError(
  error: unknown,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'win32') {
    return false
  }
  return (
    readErrnoCode(error) === 'EPERM' ||
    (error instanceof ManagedCodexHomeTemporarilyUnavailableError &&
      !(error instanceof ManagedCodexHomeUnreadableForUserError) &&
      readErrnoCode(error.cause) === 'EPERM')
  )
}

export async function retryOnWindowsEperm<T>(
  operation: () => T | Promise<T>,
  options: WindowsPermissionRetryOptions = {}
): Promise<{ kind: 'ok'; value: T } | { kind: 'permission-denied'; error: unknown }> {
  const platform = options.platform ?? process.platform
  const retries = options.retries ?? 3
  const delayMs = options.delayMs ?? 250
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      await sleep(delayMs)
    }
    try {
      return { kind: 'ok', value: await operation() }
    } catch (error) {
      if (
        error instanceof ManagedCodexHomeUnreadableForUserError ||
        isManagedCodexHomePermissionDeniedError(error, platform)
      ) {
        return { kind: 'permission-denied', error }
      }
      if (!isWindowsEpermError(error, platform)) {
        throw error
      }
      lastError = error
    }
  }
  return { kind: 'permission-denied', error: lastError }
}

function pathsEqual(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function pathIsInsideOrEqual(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

async function canonicalizeNearestExistingAncestor(targetPath: string): Promise<string> {
  let current = resolve(targetPath)
  const suffix: string[] = []
  while (true) {
    try {
      const canonical = await realpath(current)
      return suffix.length === 0 ? canonical : join(canonical, ...suffix.toReversed())
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      const parent = dirname(current)
      if (parent === current) {
        return resolve(targetPath)
      }
      suffix.push(basename(current))
      current = parent
    }
  }
}

export async function cleanupCreatedHostReauthHome(created: CreatedHostReauthHome): Promise<void> {
  if (created.createdHomeDir) {
    try {
      const entry = await lstat(created.managedHomePath)
      if (!entry.isSymbolicLink() && entry.isDirectory()) {
        await rm(created.managedHomePath, {
          recursive: true,
          force: true,
          maxRetries: WINDOWS_RM_MAX_RETRIES,
          retryDelay: WINDOWS_RM_RETRY_DELAY_MS
        })
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        console.warn('[codex-accounts] Failed to clean up created managed home:', error)
      }
    }
  }
  if (created.createdAccountDir) {
    // Non-empty parent directories must keep existing sibling files intact.
    await rmdir(created.accountDirPath).catch(() => {})
  }
}

async function inspectReplacementSlotPath(
  targetPath: string,
  permissionRetry?: WindowsPermissionRetryOptions,
  lstatPath: (path: string) => Promise<Awaited<ReturnType<typeof lstat>>> = lstat
): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  let result: Awaited<
    ReturnType<typeof retryOnWindowsEperm<Awaited<ReturnType<typeof lstat>> | null>>
  >
  try {
    result = await retryOnWindowsEperm(async () => {
      try {
        return await lstatPath(targetPath)
      } catch (err) {
        if (isDefinitiveAbsence(err)) {
          return null
        }
        throw err
      }
    }, permissionRetry)
  } catch (err) {
    throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: err })
  }
  if (result.kind === 'permission-denied') {
    throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: result.error })
  }
  return result.value
}

/**
 * Creates `<managedAccountsRoot>/<accountId>/home` under the current user after verifying
 * boundaries against `~/.codex`, without touching the old unreadable cross-user directory.
 */
export async function createReplacementHostManagedHome(options: {
  accountId: string
  persistedHomePath: string
  managedAccountsRoot: string
  systemCodexHomePath: string
  originalError: unknown
  permissionRetry?: WindowsPermissionRetryOptions
  lstatPath?: (path: string) => Promise<Awaited<ReturnType<typeof lstat>>>
  assertOwnedHome: (candidatePath: string, expectedAccountId: string) => string | Promise<string>
}): Promise<{ managedHomePath: string; createdHome: CreatedHostReauthHome }> {
  const { accountId, persistedHomePath, managedAccountsRoot, systemCodexHomePath } = options
  if (!accountId || accountId === '.' || accountId === '..' || /[\\/\0]/.test(accountId)) {
    throw new UntrustedManagedCodexHomeError(
      'Managed Codex home does not match its persisted account ID.'
    )
  }
  const resolvedRoot = resolve(managedAccountsRoot)
  const accountDirPath = join(resolvedRoot, accountId)
  const expectedHomePath = join(accountDirPath, 'home')
  if (pathsEqual(persistedHomePath, expectedHomePath)) {
    throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: options.originalError })
  }
  const canonicalSystemHome = await canonicalizeNearestExistingAncestor(systemCodexHomePath)
  const canonicalRoot = await canonicalizeNearestExistingAncestor(resolvedRoot)
  if (pathIsInsideOrEqual(canonicalSystemHome, canonicalRoot)) {
    throw new UntrustedManagedCodexHomeError(
      'Managed Codex home resolves inside the system Codex home.'
    )
  }
  // Pre-validate account slot and home target before creating any directories on disk.
  const existingAccountDir = await inspectReplacementSlotPath(
    accountDirPath,
    options.permissionRetry,
    options.lstatPath
  )
  if (existingAccountDir) {
    const canonicalDir =
      existingAccountDir.isSymbolicLink() || !existingAccountDir.isDirectory()
        ? null
        : await realpath(accountDirPath)
    if (
      !canonicalDir ||
      pathIsInsideOrEqual(canonicalSystemHome, canonicalDir) ||
      !pathsEqual(canonicalDir, join(canonicalRoot, accountId))
    ) {
      throw new UntrustedManagedCodexHomeError(
        'Managed Codex home does not match its persisted account ID.'
      )
    }
  }
  const existingHome = await inspectReplacementSlotPath(
    expectedHomePath,
    options.permissionRetry,
    options.lstatPath
  )
  if (existingHome) {
    throw new ManagedCodexHomeUnreadableForUserError()
  }

  await mkdir(resolvedRoot, { recursive: true })
  if (pathIsInsideOrEqual(canonicalSystemHome, await realpath(resolvedRoot))) {
    throw new UntrustedManagedCodexHomeError(
      'Managed Codex home resolves inside the system Codex home.'
    )
  }
  let createdAccountDir = false
  let createdHomeDir = false
  try {
    try {
      await mkdir(accountDirPath)
      createdAccountDir = true
    } catch (error) {
      if (readErrnoCode(error) !== 'EEXIST') {
        throw error
      }
    }
    await mkdir(expectedHomePath)
    createdHomeDir = true
    await writeFile(join(expectedHomePath, MANAGED_HOME_MARKER), `${accountId}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600
    })
    const managedHomePath = await options.assertOwnedHome(expectedHomePath, accountId)
    return {
      managedHomePath,
      createdHome: { managedHomePath, accountDirPath, createdAccountDir, createdHomeDir }
    }
  } catch (error) {
    await cleanupCreatedHostReauthHome({
      managedHomePath: expectedHomePath,
      accountDirPath,
      createdAccountDir,
      createdHomeDir
    })
    if (isManagedCodexHomePermissionDeniedError(error, options.permissionRetry?.platform)) {
      throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: error })
    }
    throw error
  }
}
