import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER,
  ManagedCodexHomeTemporarilyUnavailableError,
  MISSING_MANAGED_HOME_MESSAGE,
  UntrustedManagedCodexHomeError,
  type HostCodexManagedHomeVerdict
} from './host-codex-managed-home-ownership'

type HostCodexManagedHomeOwnershipAsyncOptions = {
  candidatePath: string
  managedAccountsRoot: string
  systemCodexHomePath: string
  expectedAccountId?: string
}

async function readMarkerAsync(home: string): Promise<{ isFile: boolean; contents: string }> {
  for (const name of [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER]) {
    const path = join(home, name)
    try {
      const isFile = (await lstat(path)).isFile()
      return { isFile, contents: isFile ? await readFile(path, 'utf-8') : '' }
    } catch (error) {
      if (name === LINKED_MANAGED_HOME_MARKER || !isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  throw new Error('unreachable')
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

async function canonicalizeIfPresentAsync(candidatePath: string): Promise<string> {
  const resolvedPath = resolve(candidatePath)
  try {
    return await realpath(resolvedPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return resolvedPath
    }
    throw error
  }
}

async function evaluateAsync({
  candidatePath,
  managedAccountsRoot,
  systemCodexHomePath,
  expectedAccountId
}: HostCodexManagedHomeOwnershipAsyncOptions): Promise<HostCodexManagedHomeVerdict> {
  const resolvedCandidate = resolve(candidatePath)
  const resolvedRoot = resolve(managedAccountsRoot)

  let canonicalCandidate: string
  try {
    await stat(resolvedCandidate)
    canonicalCandidate = await realpath(resolvedCandidate)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: 'untrusted', reason: MISSING_MANAGED_HOME_MESSAGE }
    }
    return { kind: 'indeterminate', error }
  }

  let canonicalRoot: string
  let canonicalSystemHome: string
  try {
    canonicalRoot = await realpath(resolvedRoot)
    canonicalSystemHome = await canonicalizeIfPresentAsync(systemCodexHomePath)
  } catch (error) {
    return { kind: 'indeterminate', error }
  }

  if (expectedAccountId !== undefined) {
    const candidateUsesManagedRootSpelling =
      pathIsInsideOrEqual(resolvedRoot, resolvedCandidate) ||
      pathIsInsideOrEqual(canonicalRoot, resolvedCandidate)
    let canonicalExpectedHome: string
    try {
      canonicalExpectedHome = await canonicalizeIfPresentAsync(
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

  let markerIsRegularFile: boolean
  let markerContents: string
  try {
    const marker = await readMarkerAsync(canonicalCandidate)
    markerIsRegularFile = marker.isFile
    markerContents = marker.contents
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: 'untrusted', reason: 'Managed Codex home is missing Orca ownership marker.' }
    }
    return { kind: 'indeterminate', error }
  }
  if (!markerIsRegularFile) {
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

/** Async counterpart to assertOwnedHostCodexManagedHomePath for timer/IPC paths. */
export async function assertOwnedHostCodexManagedHomePathAsync(
  options: HostCodexManagedHomeOwnershipAsyncOptions
): Promise<string> {
  const verdict = await evaluateAsync(options)
  if (verdict.kind === 'owned') {
    return verdict.homePath
  }
  if (verdict.kind === 'untrusted') {
    throw new UntrustedManagedCodexHomeError(verdict.reason)
  }
  throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: verdict.error })
}
