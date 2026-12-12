import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '../../../../shared/git/metadata/git-metadata-path'
import {
  parseWorktreePreparationMarkerFilename,
  WORKTREE_CREATE_PREPARATION_DIRECTORY
} from '../../../../shared/worktree/creation/create-preparation'
import { lstatBigInt, readdir, readUtf8File, unlink } from '../../../filesystem/asar-transparent-fs'
import { removeHostTree, toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  canonicalPreparationHostKey,
  parsePreparationCheckoutIdentity,
  parsePreparationOwnershipMarker
} from '../../../git/worktrees/creation/worktree-preparation-ownership-marker'
import { buildWorktreeAdminOptions } from '../../../git/worktrees/removal/missing-worktree-registration-removal'
import {
  gitExecOptions,
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
  type AddWorktreeOptions
} from '../../../git/worktrees/worktree-operation-options'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  isOrphanPathMissing,
  MAX_PREPARATION_MARKER_BYTES,
  verifyOrphanCandidateSafeToDelete,
  type VerifiedOrphanCandidate
} from './worktree-create-preparation-orphan-verification'
import type { PreparationOwnerProbe } from './worktree-create-preparation-stale-cleanup'

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function resolveCanonicalRepoCommonDir(
  repoPath: string,
  options: AddWorktreeOptions,
  metadataOptions: GitMetadataPathOptions
): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--git-common-dir'],
      gitExecOptions(repoPath, options)
    )
    const resolved = resolveGitMetadataPath(repoPath, stdout, metadataOptions)
    if (!resolved) {
      return null
    }
    return await canonicalPreparationHostKey(resolved)
  } catch {
    return null
  }
}

/** Reclaims orphaned dead-PID `.orca-preparing/<pid>-<uuid>` checkouts backed by a durable Orca ownership marker. */
export async function reclaimOrphanedPreparationDirectories(
  repoPath: string,
  workspaceRoot: string,
  options: AddWorktreeOptions,
  probe: PreparationOwnerProbe
): Promise<void> {
  const machine = probe.machineIdentity()
  if (!machine || (await blockedWslDistroForPath(repoPath, options.wslDistro))) {
    return
  }
  const timeoutMs = options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
  const signal = combineSignal(options.signal, timeoutMs)
  signal.throwIfAborted()

  const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
  const metadataOptions: GitMetadataPathOptions = {
    ...(adminOptions.wslDistro ? { wslDistro: adminOptions.wslDistro } : {}),
    ...(adminOptions.translateGuestPath
      ? { translateGuestPath: adminOptions.translateGuestPath }
      : {})
  }
  const pathApi = isWindowsAbsolutePathLike(workspaceRoot) ? win32 : posix
  const preparationRoot = pathApi.join(workspaceRoot, WORKTREE_CREATE_PREPARATION_DIRECTORY)
  const hostPrepRoot = resolveWorktreeHostPath(preparationRoot, metadataOptions)
  if (!hostPrepRoot) {
    return
  }
  const prepRootFsPath = toHostFilesystemPath(hostPrepRoot)
  let prepRootStat
  try {
    prepRootStat = await waitForPromiseWithSignal(lstatBigInt(prepRootFsPath), signal)
  } catch {
    return
  }
  if (!prepRootStat.isDirectory() || prepRootStat.isSymbolicLink()) {
    return
  }

  let entries: string[]
  try {
    entries = await waitForPromiseWithSignal(readdir(prepRootFsPath), signal)
  } catch {
    return
  }

  const rawMarkerEntries = entries
    .map((entryName) => ({ entryName, parsed: parseWorktreePreparationMarkerFilename(entryName) }))
    .filter(
      (item): item is { entryName: string; parsed: { preparationId: string; ownerPid: number } } =>
        item.parsed !== null && !probe.isProcessAlive(item.parsed.ownerPid)
    )
  if (rawMarkerEntries.length === 0) {
    return
  }

  const canonicalCommonDir = await resolveCanonicalRepoCommonDir(
    repoPath,
    { ...options, signal },
    metadataOptions
  )
  if (!canonicalCommonDir) {
    return
  }

  const candidates: VerifiedOrphanCandidate[] = []
  for (const { entryName, parsed } of rawMarkerEntries) {
    signal.throwIfAborted()
    const markerPath = toHostFilesystemPath(join(hostPrepRoot, entryName))
    let markerStat
    try {
      markerStat = await waitForPromiseWithSignal(lstatBigInt(markerPath), signal)
    } catch {
      continue
    }
    if (
      !markerStat.isFile() ||
      markerStat.isSymbolicLink() ||
      markerStat.size > MAX_PREPARATION_MARKER_BYTES
    ) {
      continue
    }
    let rawMarker: string
    try {
      rawMarker = await waitForPromiseWithSignal(readUtf8File(markerPath), signal)
    } catch {
      continue
    }
    const marker = parsePreparationOwnershipMarker(rawMarker)
    if (
      !marker ||
      marker.preparationId !== parsed.preparationId ||
      marker.pid !== parsed.ownerPid ||
      marker.machine !== machine ||
      marker.repoCommonDir !== canonicalCommonDir
    ) {
      continue
    }
    const expectedIdentity = parsePreparationCheckoutIdentity(marker.checkoutIdentity)
    if (!expectedIdentity) {
      continue
    }
    const entryWorktreePath = pathApi.join(preparationRoot, parsed.preparationId)
    const hostEntryPath = resolveWorktreeHostPath(entryWorktreePath, metadataOptions)
    if (!hostEntryPath) {
      continue
    }
    if (await isOrphanPathMissing(hostEntryPath, signal)) {
      await waitForPromiseWithSignal(unlink(markerPath), signal).catch(() => {})
      continue
    }
    candidates.push({
      preparationId: parsed.preparationId,
      markerPath,
      markerStat: { dev: markerStat.dev, ino: markerStat.ino },
      marker,
      expectedIdentity,
      entryWorktreePath,
      hostEntryPath
    })
  }

  for (const candidate of candidates) {
    signal.throwIfAborted()
    const verifySafe = () =>
      verifyOrphanCandidateSafeToDelete({
        repoPath,
        prepRootFsPath,
        prepRootStat,
        candidate,
        machine,
        canonicalCommonDir,
        options,
        metadataOptions,
        signal
      })
    if (!(await verifySafe())) {
      continue
    }
    await removeHostTree(candidate.hostEntryPath, {
      signal,
      beforeAttempt: verifySafe
    }).catch(() => {})
    // Delete the durable marker last, only after the checkout tree is confirmed gone.
    if (await isOrphanPathMissing(candidate.hostEntryPath, signal)) {
      await waitForPromiseWithSignal(unlink(candidate.markerPath), signal).catch(() => {})
    }
  }
}
