import { resolve, relative, isAbsolute, sep, dirname } from 'node:path'
import { statSync, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { lstatBigInt, realpath } from '../asar-transparent-fs'
import { realpathAcrossWslDriveMount } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

/** Check native-path containment; accept Unicode-equivalent spellings only after proving filesystem identity. */
export function isDescendantOrEqual(resolvedTarget: string, resolvedBase: string): boolean {
  if (isDescendantOrEqualExact(resolvedTarget, resolvedBase)) {
    return true
  }
  const ancestor = foldedContainmentAncestor(resolvedTarget, resolvedBase)
  return ancestor !== null && isSameFilesystemObject(ancestor, resolvedBase)
}

/** Containment as spelled, with no filesystem I/O. */
export function isDescendantOrEqualExact(resolvedTarget: string, resolvedBase: string): boolean {
  if (resolvedTarget === resolvedBase) {
    return true
  }
  const rel = relative(resolvedBase, resolvedTarget)
  // Reject parent/cross-drive escapes with isAbsolute; rejoin comparison would wrongly reject Windows drive/root case differences.
  return rel !== '' && !(rel === '..' || rel.startsWith(`..${sep}`)) && !isAbsolute(rel)
}

/** Avoid ICU scans and control-character regex linting on this per-root hot path. */
function hasNonAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0x7f) {
      return true
    }
  }
  return false
}

/** Locate a Unicode-equivalent ancestor by component count; NFD is longer than NFC. Filesystem identity must still prove containment (#21172). */
function foldedContainmentAncestor(resolvedTarget: string, resolvedBase: string): string | null {
  if (!hasNonAscii(resolvedTarget) || !hasNonAscii(resolvedBase)) {
    return null
  }
  const foldedBase = resolvedBase.normalize('NFC')
  const foldedTarget = resolvedTarget.normalize('NFC')
  if (!isDescendantOrEqualExact(foldedTarget, foldedBase)) {
    return null
  }
  const descent = relative(foldedBase, foldedTarget)
  let ancestor = resolvedTarget
  for (let depth = descent === '' ? 0 : descent.split(sep).length; depth > 0; depth -= 1) {
    ancestor = dirname(ancestor)
  }
  return ancestor
}

export function isSameIdentity(statA: Stats, statB: Stats): boolean {
  return statA.ino !== 0 && statA.dev === statB.dev && statA.ino === statB.ino
}

/** Fail closed unless both spellings have a nonzero inode and match filesystem identity; folded names alone can be distinct on ext4. */
function isSameFilesystemObject(pathA: string, pathB: string): boolean {
  try {
    return isSameIdentity(statSync(pathA), statSync(pathB))
  } catch {
    return false
  }
}

async function isSameFilesystemObjectAsync(pathA: string, pathB: string): Promise<boolean> {
  try {
    // Authorization can hold a single WSL worker permit. Don't leave a sibling stat running on failure.
    if (process.platform === 'win32') {
      return isSameIdentity(await stat(pathA), await stat(pathB))
    }
    const [statA, statB] = await Promise.all([stat(pathA), stat(pathB)])
    return isSameIdentity(statA, statB)
  } catch {
    return false
  }
}

/** WSL folders are case-sensitive, so their spellings always name different entries. */
function isWindowsCaseVariant(pathA: string, pathB: string): boolean {
  return (
    sep === '\\' &&
    pathA.length === pathB.length &&
    pathA.toLowerCase() === pathB.toLowerCase() &&
    !isWslUncPath(pathA)
  )
}

/** Windows reports an unknown file id as 0 or as an unsigned -1, which Node reads as signed. */
function isKnownWindowsFileId(ino: bigint): boolean {
  return ino !== 0n && BigInt.asUintN(64, ino) !== 0xffff_ffff_ffff_ffffn
}

/** lstat, because delete and rename act on the entry itself: a link to the root is not the root. */
async function isSameDirectoryEntry(pathA: string, pathB: string): Promise<boolean> {
  try {
    const [statA, statB] = await Promise.all([lstatBigInt(pathA), lstatBigInt(pathB)])
    if (
      !statA.isDirectory() ||
      !statB.isDirectory() ||
      statA.dev === 0n ||
      !isKnownWindowsFileId(statA.ino) ||
      statA.dev !== statB.dev ||
      statA.ino !== statB.ino
    ) {
      return false
    }
    // ReFS and network shares can truncate or repeat a file id.
    const [canonicalA, canonicalB] = await Promise.all([realpath(pathA), realpath(pathB)])
    return canonicalA === canonicalB
  } catch {
    return false
  }
}

/** isDescendantOrEqual for event-loop callers: never blocks, and also proves a Windows root spelled in another letter case. */
export async function isDescendantOrEqualAsync(
  resolvedTarget: string,
  resolvedBase: string
): Promise<boolean> {
  return isDescendantOrEqualToAnyAsync(resolvedTarget, [resolvedBase])
}

function hasExactAncestorInSet(
  resolvedTarget: string,
  resolvedBases: ReadonlySet<unknown>
): boolean {
  if (resolvedBases.size === 0) {
    return false
  }
  let candidate = resolvedTarget
  while (true) {
    // Re-check exact containment on hit so unnormalized segments like `..` cannot produce a new match.
    if (resolvedBases.has(candidate) && isDescendantOrEqualExact(resolvedTarget, candidate)) {
      return true
    }
    const parent = dirname(candidate)
    if (parent === candidate) {
      return false
    }
    candidate = parent
  }
}

/** Whether any base contains the target; the I/O-free exact pass runs first so only an equivalent spelling waits. */
export async function isDescendantOrEqualToAnyAsync(
  resolvedTarget: string,
  resolvedBases: Iterable<string>
): Promise<boolean> {
  if (resolvedBases instanceof Set && hasExactAncestorInSet(resolvedTarget, resolvedBases)) {
    return true
  }
  // Snapshot before awaiting: callers pass live registries.
  const bases = [...resolvedBases]
  if (bases.some((base) => isDescendantOrEqualExact(resolvedTarget, base))) {
    return true
  }
  for (const base of bases) {
    if (
      isWindowsCaseVariant(resolvedTarget, base) &&
      (await isSameDirectoryEntry(resolvedTarget, base))
    ) {
      return true
    }
    const ancestor = foldedContainmentAncestor(resolvedTarget, base)
    if (ancestor !== null && (await isSameFilesystemObjectAsync(ancestor, base))) {
      return true
    }
  }
  return false
}

// Match the full Node phrase so unrelated ENOENT mentions cannot imply absence.
const ENOENT_MESSAGE = /\bENOENT: no such file or directory\b/

export function isENOENT(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if ('code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
    return true
  }
  // Relay RPC replaces Node codes; accept its canonical message from trusted hosts. Local realpath containment still uses actual filesystem identity.
  return ENOENT_MESSAGE.test(error.message)
}

/** An existence probe's "not there": also ENOTDIR, since `file.txt/child` cannot exist either. */
export function isPathAbsentError(error: unknown): boolean {
  return isENOENT(error) || isDefinitiveAbsence(error)
}

export async function normalizeExistingPath(resolvedPath: string): Promise<string> {
  try {
    return resolve(await realpathAcrossWslDriveMount(resolvedPath))
  } catch (error) {
    if (isENOENT(error)) {
      return resolvedPath
    }
    throw error
  }
}

export function validateGitRelativeFilePath(worktreePath: string, filePath: string): string {
  if (!filePath || filePath.includes('\0') || resolve(filePath) === filePath) {
    throw new Error('Access denied: invalid git file path')
  }

  const resolvedFilePath = resolve(worktreePath, filePath)
  if (!isDescendantOrEqual(resolvedFilePath, worktreePath)) {
    throw new Error('Access denied: git file path escapes the selected worktree')
  }

  const normalizedRelativePath = relative(worktreePath, resolvedFilePath)
  if (!normalizedRelativePath) {
    throw new Error('Access denied: invalid git file path')
  }

  return normalizedRelativePath
}

export function validateFullGitObjectId(value: string, label: string): string {
  const pattern = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/
  if (!pattern.test(value)) {
    throw new Error(`${label} must be a full git object id`)
  }
  return value
}
