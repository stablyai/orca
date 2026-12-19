import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

type HostCodexManagedHomeOwnershipOptions = {
  candidatePath: string
  managedAccountsRoot: string
  systemCodexHomePath: string
  expectedAccountId?: string
}

export const MISSING_MANAGED_HOME_MESSAGE = 'Managed Codex home directory does not exist on disk.'

/** Proven absence of the home itself, as host, mounted and in-distro WSL checks report it. */
export const isMissingManagedCodexHome = (error: unknown): boolean =>
  error instanceof Error && error.message === MISSING_MANAGED_HOME_MESSAGE

export const MANAGED_HOME_MARKER = '.orca-managed-home'
/**
 * Replaces the marker before a Windows home gets junctions: older builds refuse to use or delete
 * a home without the first one, and their recursive delete would follow a junction into ~/.codex.
 */
export const LINKED_MANAGED_HOME_MARKER = '.orca-managed-home-linked'

// The linked marker is read second: a share pass renames the first into it, never back, so a
// rename landing between the two reads still finds one of them.
type HomeRead = { kind: 'realpath' | 'lstat' | 'contents'; path: string }
type HomeProbe<T> = Generator<HomeRead, T, string | undefined>

function* readMarker(home: string): HomeProbe<string | undefined> {
  for (const name of [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER]) {
    const path = join(home, name)
    try {
      return (yield { kind: 'lstat', path }) === 'file'
        ? yield { kind: 'contents', path }
        : undefined
    } catch (error) {
      if (name === LINKED_MANAGED_HOME_MARKER || !isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  throw new Error('unreachable')
}

/** Only `untrusted` may clear selection; `indeterminate` must refuse use without erasing state. */
export type HostCodexManagedHomeVerdict =
  | { kind: 'owned'; homePath: string }
  | { kind: 'untrusted'; reason: string }
  | { kind: 'indeterminate'; error: unknown }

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

function pathsEqual(left: string, right: string): boolean {
  const resolvedLeft = resolve(left)
  const resolvedRight = resolve(right)
  return process.platform === 'win32'
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight
}

function pathIsInsideOrEqual(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath)
  return (
    relativePath === '' ||
    (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${sep}`))
  )
}

// Missing optional homes can use resolved paths; other read failures must remain indeterminate.
function* canonicalizeIfPresent(candidatePath: string): HomeProbe<string> {
  const resolvedPath = resolve(candidatePath)
  try {
    return (yield { kind: 'realpath', path: resolvedPath })!
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return resolvedPath
    }
    throw error
  }
}

function* evaluate({
  candidatePath,
  managedAccountsRoot,
  systemCodexHomePath,
  expectedAccountId
}: HostCodexManagedHomeOwnershipOptions): HomeProbe<HostCodexManagedHomeVerdict> {
  const resolvedCandidate = resolve(candidatePath)
  const resolvedRoot = resolve(managedAccountsRoot)

  // Avoid existsSync: it conflates a missing home with transient permission failures.
  let canonicalCandidate: string
  try {
    canonicalCandidate = (yield { kind: 'realpath', path: resolvedCandidate })!
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: 'untrusted', reason: MISSING_MANAGED_HOME_MESSAGE }
    }
    return { kind: 'indeterminate', error }
  }

  let canonicalRoot: string
  let canonicalSystemHome: string
  try {
    canonicalRoot = (yield { kind: 'realpath', path: resolvedRoot })!
    canonicalSystemHome = yield* canonicalizeIfPresent(systemCodexHomePath)
  } catch (error) {
    return { kind: 'indeterminate', error }
  }

  if (expectedAccountId !== undefined) {
    const candidateUsesManagedRootSpelling =
      pathIsInsideOrEqual(resolvedRoot, resolvedCandidate) ||
      pathIsInsideOrEqual(canonicalRoot, resolvedCandidate)
    let canonicalExpectedHome: string
    try {
      canonicalExpectedHome = yield* canonicalizeIfPresent(
        join(canonicalRoot, expectedAccountId, 'home')
      )
    } catch (error) {
      return { kind: 'indeterminate', error }
    }
    if (
      !candidateUsesManagedRootSpelling ||
      !pathsEqual(canonicalCandidate, canonicalExpectedHome)
    ) {
      return {
        kind: 'untrusted',
        reason: 'Managed Codex home does not match its persisted account ID.'
      }
    }
  }

  // A redirected accounts root must never allow managed writes into the system home.
  if (pathIsInsideOrEqual(canonicalSystemHome, canonicalCandidate)) {
    return {
      kind: 'untrusted',
      reason: 'Managed Codex home resolves inside the system Codex home.'
    }
  }
  if (
    !pathIsInsideOrEqual(canonicalRoot, canonicalCandidate) ||
    canonicalRoot === canonicalCandidate
  ) {
    return {
      kind: 'untrusted',
      reason: `Managed Codex home is outside current storage root (expected under ${canonicalRoot}).`
    }
  }

  let markerContents: string | undefined
  try {
    markerContents = yield* readMarker(canonicalCandidate)
  } catch (error) {
    // A missing ownership marker disproves trust; an unreadable one leaves it unknown.
    if (isDefinitiveAbsence(error)) {
      return { kind: 'untrusted', reason: 'Managed Codex home is missing Orca ownership marker.' }
    }
    return { kind: 'indeterminate', error }
  }
  if (markerContents === undefined) {
    return {
      kind: 'untrusted',
      reason: 'Managed Codex home ownership marker is not a regular file.'
    }
  }
  if (expectedAccountId !== undefined && markerContents.trim() !== expectedAccountId) {
    return {
      kind: 'untrusted',
      reason: 'Managed Codex home ownership marker does not match its account ID.'
    }
  }

  return { kind: 'owned', homePath: canonicalCandidate }
}

export function resolveHostCodexManagedHomeVerdict(
  options: HostCodexManagedHomeOwnershipOptions
): HostCodexManagedHomeVerdict {
  const probe = evaluate(options)
  let step = probe.next()
  while (!step.done) {
    const { kind, path } = step.value
    try {
      const value = {
        realpath: () => realpathSync(path),
        lstat: () => (lstatSync(path).isFile() ? 'file' : undefined),
        contents: () => readFileSync(path, 'utf8')
      }[kind]()
      step = probe.next(value)
    } catch (error) {
      step = probe.throw(error)
    }
  }
  return step.value
}

export async function readHostCodexManagedHomeVerdict(
  options: HostCodexManagedHomeOwnershipOptions
): Promise<HostCodexManagedHomeVerdict> {
  const probe = evaluate(options)
  let step = probe.next()
  while (!step.done) {
    const { kind, path } = step.value
    try {
      const value = await {
        realpath: () => realpath(path),
        lstat: () => lstat(path).then((entry) => (entry.isFile() ? 'file' : undefined)),
        contents: () => readFile(path, 'utf8')
      }[kind]()
      step = probe.next(value)
    } catch (error) {
      step = probe.throw(error)
    }
  }
  return step.value
}

export async function readOwnedHostCodexManagedHome(
  options: HostCodexManagedHomeOwnershipOptions
): Promise<string | null> {
  const verdict = await readHostCodexManagedHomeVerdict(options)
  return verdict.kind === 'owned' ? verdict.homePath : null
}

/** Distinct errors prevent transient read failures from triggering home recreation during reauth. */
export function assertOwnedHostCodexManagedHomePath(
  options: HostCodexManagedHomeOwnershipOptions
): string {
  const verdict = resolveHostCodexManagedHomeVerdict(options)
  if (verdict.kind === 'owned') {
    return verdict.homePath
  }
  if (verdict.kind === 'untrusted') {
    throw new UntrustedManagedCodexHomeError(verdict.reason)
  }
  throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: verdict.error })
}

/** An account folder whose home may be Orca's, before ownership is checked. */
export type CodexAccountHomeCandidate = { accountsRoot: string; accountId: string }

/** After a refused ownership check: permission and I/O errors leave the home's state unknown. A WSL
 *  home counts only when its distro proves it: Windows' errno for an unreachable guest is unverified. */
export async function isManagedCodexHomeProvenAbsent(
  path: string,
  assertError: unknown
): Promise<boolean> {
  if (isMissingManagedCodexHome(assertError) || parseWslUncPath(path)) {
    return isMissingManagedCodexHome(assertError)
  }
  try {
    await lstat(path)
    return false
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}
