import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  assertWorktreeUnlockedForRemoval,
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError,
  unconfirmedCheckoutAtPathError
} from '../../../shared/worktree/removal/removal'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import type { AcceptedCheckoutGuard } from './worktree-removal-gitdir-identity'
import { lstat, stat, readFile, realpath } from 'node:fs/promises'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '../../../shared/worktree/removal/nested-removal'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  containsPath,
  getPathOps,
  isHomeDirectoryRemovalPath,
  isRemovalHomeAuthorityResolved,
  type WorktreeRemovalHomeAuthority
} from './worktree-removal-home-guard'
import {
  gitFileProvesOrphanedWorktreeDirectory,
  type WorktreeProofAccess
} from './worktree-orphan-gitdir-proof'

const ORCA_CREATION_SOURCES = new Set<NonNullable<WorktreeMeta['orcaCreationSource']>>([
  'desktop',
  'runtime',
  'cli',
  'ssh'
])
const ORCA_OWNED_PROVENANCE_META_KEYS = [
  'orcaCreatedAt',
  'orcaCreationSource',
  'orcaCreationWorkspaceLayout',
  'automationProvenance',
  'cliProvenance',
  'orchestrationProvenance',
  'creatorProvenance',
  'botOwner'
] as const
type UnregisteredOrcaCleanupMeta = Pick<
  WorktreeMeta,
  | 'orcaCreatedAt'
  | 'orcaCreationSource'
  | 'createdAt'
  | 'createdWithAgent'
  | 'pushTarget'
  | 'sparseBaseRef'
  | 'sparsePresetId'
  | 'preserveBranchOnDelete'
>

export const ORPHANED_WORKTREE_DIRECTORY_MESSAGE =
  'Worktree is no longer registered with Git but its directory remains.'
export const UNREGISTERED_MISSING_WORKTREE_MESSAGE =
  'Worktree is no longer registered with Git and its directory is already gone.'

export function isDangerousWorktreeRemovalPath(
  worktreePath: string,
  repoPath: string,
  home: WorktreeRemovalHomeAuthority
): boolean {
  if (!worktreePath.trim()) {
    return true
  }

  if (areWorktreePathsEqual(worktreePath, repoPath)) {
    return true
  }

  const pathOps = getPathOps(worktreePath, repoPath)
  const resolvedWorktreePath = pathOps.resolve(worktreePath)
  const rootPath = pathOps.parse(resolvedWorktreePath).root
  if (resolvedWorktreePath === rootPath) {
    return true
  }

  const resolvedRepoPath = pathOps.resolve(repoPath)
  if (containsPath(resolvedWorktreePath, resolvedRepoPath, pathOps)) {
    return true
  }

  // Preserve raw syntax so the home guard can also apply the target path's own rules.
  return isHomeDirectoryRemovalPath(worktreePath, pathOps, home)
}

export function getRegisteredDeletableWorktree(
  repoPath: string,
  requestedWorktreePath: string,
  worktrees: readonly GitWorktreeInfo[],
  home: WorktreeRemovalHomeAuthority
): GitWorktreeInfo {
  const worktree = findRegisteredDeletableWorktree(repoPath, requestedWorktreePath, worktrees, home)
  if (!worktree) {
    throw new Error(`Refusing to delete unregistered worktree path: ${requestedWorktreePath}`)
  }
  return worktree
}

export function findRegisteredDeletableWorktree(
  repoPath: string,
  requestedWorktreePath: string,
  worktrees: readonly GitWorktreeInfo[],
  home: WorktreeRemovalHomeAuthority
): GitWorktreeInfo | null {
  const worktree = worktrees.find((item) => areWorktreePathsEqual(item.path, requestedWorktreePath))
  if (!worktree) {
    return null
  }
  if (
    !isRemovalHomeAuthorityResolved(home) ||
    worktree.isMainWorktree ||
    isDangerousWorktreeRemovalPath(worktree.path, repoPath, home)
  ) {
    throw new Error(`Refusing to delete protected worktree path: ${worktree.path}`)
  }
  assertWorktreeDoesNotContainRegisteredWorktree(worktree.path, worktrees)
  return worktree
}

// A commit or switch during teardown or queueing leaves the same checkout marker.
export async function assertRegisteredCheckoutUnchanged(
  repoPath: string,
  accepted: GitWorktreeInfo,
  options: GitWorktreeExecOptions
): Promise<void> {
  const rows = await listWorktreesStrict(repoPath, {
    ...options,
    includeCreatePreparations: true
  }).catch(() => {
    throwIfSignalAborted(options.signal)
    throw unconfirmedCheckoutAtPathError(accepted.path)
  })
  const current = rows.find((row) => areWorktreePathsEqual(row.path, accepted.path))
  if (
    current &&
    (current.isMainWorktree || current.branch !== accepted.branch || current.head !== accepted.head)
  ) {
    throw differentCheckoutAtPathError(accepted.path)
  }
  try {
    assertWorktreeDoesNotContainRegisteredWorktree(accepted.path, rows)
    assertWorktreeUnlockedForRemoval(current)
  } catch (error) {
    // Identity refusals must never fall through to orphan recovery.
    throw new CheckoutIdentityRefusal(errorMessage(error))
  }
}

export function assertWorktreeDoesNotContainRegisteredWorktree(
  worktreePath: string,
  worktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): void {
  const nestedWorktree = worktrees.find((item) => {
    if (areWorktreePathsEqual(item.path, worktreePath)) {
      return false
    }
    return containsPath(worktreePath, item.path, getPathOps(worktreePath, item.path))
  })
  if (nestedWorktree) {
    // Git remove --force deletes nested worktree files as untracked directories, leaving their registrations behind.
    throw new Error(`${NESTED_WORKTREE_REMOVAL_PREFIX} ${nestedWorktree.path}`)
  }
}

// Teardown can add a nested worktree without changing the marker; re-list before deleting files.
export async function assertNoNestedRegisteredWorktree(
  repoPath: string,
  canonicalWorktreePath: string,
  localOptions: LocalProjectWorktreeGitOptions,
  hasLocalOptions: boolean
): Promise<void> {
  const listingOptions = hasLocalOptions
    ? { ...localOptions, includeCreatePreparations: true }
    : { includeCreatePreparations: true }
  const worktrees = await listWorktreesStrict(repoPath, listingOptions).catch(() => {
    throw unconfirmedCheckoutAtPathError(canonicalWorktreePath)
  })
  try {
    assertWorktreeDoesNotContainRegisteredWorktree(canonicalWorktreePath, worktrees)
  } catch (error) {
    throw new CheckoutIdentityRefusal(errorMessage(error))
  }
}

export function verifyNestedWorktreeOnAcceptedCheckout(
  guard: AcceptedCheckoutGuard,
  repoPath: string,
  worktreePath: string,
  localOptions: LocalProjectWorktreeGitOptions,
  hasLocalOptions: boolean
): AcceptedCheckoutGuard {
  return {
    ...guard,
    verify: async () => {
      await guard.verify()
      await assertNoNestedRegisteredWorktree(repoPath, worktreePath, localOptions, hasLocalOptions)
    }
  }
}

export async function canSafelyRemoveOrphanedWorktreeDirectory(
  worktreePath: string,
  repoPath: string,
  home: WorktreeRemovalHomeAuthority,
  access: WorktreeProofAccess = {
    statPath: lstat,
    layoutStatPath: stat,
    readPath: (path) => readFile(path, 'utf8'),
    realPath: realpath
  }
): Promise<boolean> {
  // A .git file can also belong to a dotfiles home; unknown host home must never authorize deletion.
  if (!isRemovalHomeAuthorityResolved(home)) {
    return false
  }

  if (isDangerousWorktreeRemovalPath(worktreePath, repoPath, home)) {
    return false
  }

  const pathOps = getPathOps(worktreePath, repoPath)
  const gitFilePath = pathOps.join(worktreePath, '.git')
  return gitFileProvesOrphanedWorktreeDirectory({
    gitFilePath,
    worktreePath,
    repoPath,
    pathOps,
    access
  })
}

export function canCleanupUnregisteredOrcaWorktreeDirectory(args: {
  meta: UnregisteredOrcaCleanupMeta | null | undefined
}): boolean {
  if (hasCurrentOrcaCreationProvenance(args.meta)) {
    return true
  }

  if (hasLegacyOrcaCreationEvidence(args.meta)) {
    return true
  }

  // Users can create ordinary Git worktrees under Orca's root; path shape alone does not prove ownership.
  return false
}

function hasCurrentOrcaCreationProvenance(
  meta: Pick<WorktreeMeta, 'orcaCreatedAt' | 'orcaCreationSource'> | null | undefined
): boolean {
  return (
    typeof meta?.orcaCreatedAt === 'number' &&
    !!meta.orcaCreationSource &&
    ORCA_CREATION_SOURCES.has(meta.orcaCreationSource)
  )
}

function hasLegacyOrcaCreationEvidence(
  meta: UnregisteredOrcaCleanupMeta | null | undefined
): boolean {
  return Boolean(
    meta?.createdAt ||
    meta?.createdWithAgent ||
    meta?.pushTarget ||
    meta?.sparseBaseRef ||
    meta?.sparsePresetId ||
    meta?.preserveBranchOnDelete
  )
}

export function stripOrcaProvenanceMetaUpdates(
  updates: Partial<WorktreeMeta> | null | undefined
): Partial<WorktreeMeta> {
  const sanitized = { ...updates }
  for (const key of ORCA_OWNED_PROVENANCE_META_KEYS) {
    delete sanitized[key]
  }
  return sanitized
}

function isMissingPathError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as NodeJS.ErrnoException).code)
      : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return true
  }

  let message = ''
  if (error instanceof Error) {
    message = error.message
  } else if (error && typeof error === 'object' && 'message' in error) {
    message = String((error as { message: unknown }).message)
  } else if (typeof error === 'string') {
    message = error
  }
  return /\b(ENOENT|ENOTDIR)\b|no such file or directory|cannot find (?:the )?(?:file|path)|(?:file|path) not found/i.test(
    message
  )
}

export async function isWorktreePathMissing(
  worktreePath: string,
  statPath: (path: string) => Promise<unknown> = lstat
): Promise<boolean> {
  try {
    await statPath(worktreePath)
    return false
  } catch (error) {
    return isMissingPathError(error)
  }
}
