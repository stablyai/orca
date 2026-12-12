import { randomUUID } from 'node:crypto'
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
import {
  lstatBigInt,
  readdir,
  readUtf8File,
  rename,
  unlink
} from '../../../filesystem/asar-transparent-fs'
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
  hasLiveGitPointer,
  isOrphanPathMissing,
  matchesCheckoutIdentity,
  MAX_PREPARATION_MARKER_BYTES,
  verifyOrphanCandidateSafeToDelete,
  verifyParentAndMarkerUnchanged,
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
  metadataOptions: GitMetadataPathOptions,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--git-common-dir'],
      gitExecOptions(repoPath, options)
    )
    const resolved = resolveGitMetadataPath(repoPath, stdout, metadataOptions)
    if (!resolved || (await blockedWslDistroForPath(resolved, options.wslDistro))) {
      return null
    }
    return await canonicalPreparationHostKey(resolved, signal)
  } catch {
    return null
  }
}

async function unlinkVerifiedMarker(params: {
  prepRootFsPath: string
  prepRootStat: { dev: bigint; ino: bigint }
  candidate: VerifiedOrphanCandidate
  machine: string
  canonicalCommonDir: string
  signal: AbortSignal
}): Promise<void> {
  if (!(await verifyParentAndMarkerUnchanged(params))) {
    return
  }
  await waitForPromiseWithSignal(unlink(params.candidate.markerPath), params.signal).catch(() => {})
}

/** Reclaims orphaned dead-PID `.orca-preparing/<pid>-<uuid>` checkouts backed by a durable Orca ownership marker. */
export async function reclaimOrphanedPreparationDirectories(
  repoPath: string,
  workspaceRoot: string,
  options: AddWorktreeOptions,
  probe: PreparationOwnerProbe
): Promise<void> {
  const machine = probe.machineIdentity()
  if (
    !machine ||
    (await blockedWslDistroForPath(repoPath, options.wslDistro)) ||
    (await blockedWslDistroForPath(workspaceRoot, options.wslDistro))
  ) {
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
  if (!hostPrepRoot || (await blockedWslDistroForPath(hostPrepRoot, options.wslDistro))) {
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
    metadataOptions,
    signal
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
    if (!hostEntryPath || (await blockedWslDistroForPath(hostEntryPath, options.wslDistro))) {
      continue
    }
    const candidate: VerifiedOrphanCandidate = {
      preparationId: parsed.preparationId,
      markerPath,
      markerStat: { dev: markerStat.dev, ino: markerStat.ino },
      marker,
      expectedIdentity,
      entryWorktreePath,
      hostEntryPath
    }
    if (await isOrphanPathMissing(hostEntryPath, signal)) {
      await unlinkVerifiedMarker({
        prepRootFsPath,
        prepRootStat,
        candidate,
        machine,
        canonicalCommonDir,
        signal
      })
      continue
    }
    candidates.push(candidate)
  }

  for (const candidate of candidates) {
    signal.throwIfAborted()
    const safe = await verifyOrphanCandidateSafeToDelete({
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
    if (!safe) {
      continue
    }
    // Atomically quarantine before recursive disposal and verify the moved tree still matches identity.
    const quarantineHostPath = `${candidate.hostEntryPath}.reclaiming-${process.pid}-${randomUUID()}`
    const entryFsPath = toHostFilesystemPath(candidate.hostEntryPath)
    const quarantineFsPath = toHostFilesystemPath(quarantineHostPath)
    try {
      await waitForPromiseWithSignal(rename(entryFsPath, quarantineFsPath), signal)
    } catch {
      continue
    }
    const verifyQuarantined = async (): Promise<boolean> => {
      try {
        if (
          !(await verifyParentAndMarkerUnchanged({
            prepRootFsPath,
            prepRootStat,
            candidate,
            machine,
            canonicalCommonDir,
            signal
          }))
        ) {
          return false
        }
        const quarantinedStat = await waitForPromiseWithSignal(
          lstatBigInt(quarantineFsPath),
          signal
        )
        if (!matchesCheckoutIdentity(quarantinedStat, candidate.expectedIdentity)) {
          return false
        }
        return !(await hasLiveGitPointer(
          candidate.entryWorktreePath,
          quarantineHostPath,
          canonicalCommonDir,
          options,
          metadataOptions,
          signal
        ))
      } catch {
        return false
      }
    }
    if (!(await verifyQuarantined())) {
      await waitForPromiseWithSignal(rename(quarantineFsPath, entryFsPath), signal).catch(() => {})
      continue
    }
    await removeHostTree(quarantineHostPath, {
      signal,
      beforeAttempt: verifyQuarantined
    }).catch(() => {})
    if (
      (await isOrphanPathMissing(quarantineHostPath, signal)) &&
      (await isOrphanPathMissing(candidate.hostEntryPath, signal))
    ) {
      await unlinkVerifiedMarker({
        prepRootFsPath,
        prepRootStat,
        candidate,
        machine,
        canonicalCommonDir,
        signal
      })
    }
  }
}
