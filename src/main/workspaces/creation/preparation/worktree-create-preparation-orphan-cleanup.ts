import { randomUUID } from 'node:crypto'
import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '#shared/git/metadata/git-metadata-path'
import {
  parseWorktreePreparationMarkerFilename,
  WORKTREE_CREATE_PREPARATION_DIRECTORY
} from '#shared/worktree/creation/create-preparation'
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
import { buildWorktreeAdminOptions } from '../../../git/worktrees/catalog/worktree-admin-options'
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
  verifyParentAndMarkerUnchanged,
  type VerifiedOrphanCandidate
} from './worktree-create-preparation-orphan-verification'
import type { PreparationOwnerProbe } from './worktree-create-preparation-stale-cleanup'

const RECLAIMING_SUFFIX_PATTERN =
  /^\.reclaiming-([1-9]\d*)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function parseReclaimingPid(entryName: string, preparationId: string): number | null {
  if (!entryName.startsWith(preparationId)) {
    return null
  }
  const match = RECLAIMING_SUFFIX_PATTERN.exec(entryName.slice(preparationId.length))
  if (!match) {
    return null
  }
  const pid = Number(match[1])
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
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

async function hasAnyReclaimingSibling(
  prepRootFsPath: string,
  preparationId: string,
  signal: AbortSignal
): Promise<boolean> {
  try {
    const currentEntries = await waitForPromiseWithSignal(readdir(prepRootFsPath), signal)
    return currentEntries.some((name) => parseReclaimingPid(name, preparationId) !== null)
  } catch {
    return true
  }
}

type PreparationMarkerName = { preparationId: string; ownerPid: number }

function findDeadOwnerMarkers(
  entries: readonly string[],
  probe: PreparationOwnerProbe
): { entryName: string; parsed: PreparationMarkerName }[] {
  return entries
    .map((entryName) => ({ entryName, parsed: parseWorktreePreparationMarkerFilename(entryName) }))
    .filter(
      (item): item is { entryName: string; parsed: PreparationMarkerName } =>
        item.parsed !== null && !probe.isProcessAlive(item.parsed.ownerPid)
    )
}

/** What the marker vouches for; null unless this machine and repo wrote it under that name. */
function acceptMarker(
  rawMarker: string | null,
  named: PreparationMarkerName,
  machine: string,
  canonicalCommonDir: string
): Pick<VerifiedOrphanCandidate, 'marker' | 'expectedIdentity'> | null {
  const marker = rawMarker ? parsePreparationOwnershipMarker(rawMarker) : null
  if (
    !marker ||
    marker.preparationId !== named.preparationId ||
    marker.pid !== named.ownerPid ||
    marker.machine !== machine ||
    marker.repoCommonDir !== canonicalCommonDir
  ) {
    return null
  }
  const expectedIdentity = parsePreparationCheckoutIdentity(marker.checkoutIdentity)
  return expectedIdentity && { marker, expectedIdentity }
}

/** `.reclaiming-<pid>-<uuid>` trees an interrupted reclaim left. */
function findQuarantines(
  entries: readonly string[],
  preparationId: string
): { name: string; pid: number }[] {
  return entries
    .map((name) => ({ name, pid: parseReclaimingPid(name, preparationId) }))
    .filter((item): item is { name: string; pid: number } => item.pid !== null)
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
  const prepRootStat = await waitForPromiseWithSignal(lstatBigInt(prepRootFsPath), signal).catch(
    () => null
  )
  if (!prepRootStat || !prepRootStat.isDirectory() || prepRootStat.isSymbolicLink()) {
    return
  }
  const entries = await waitForPromiseWithSignal(readdir(prepRootFsPath), signal).catch(() => null)
  if (!entries) {
    return
  }

  const deadOwnerMarkers = findDeadOwnerMarkers(entries, probe)
  if (deadOwnerMarkers.length === 0) {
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

  for (const { entryName, parsed } of deadOwnerMarkers) {
    signal.throwIfAborted()
    const markerPath = toHostFilesystemPath(join(hostPrepRoot, entryName))
    const markerStat = await waitForPromiseWithSignal(lstatBigInt(markerPath), signal).catch(
      () => null
    )
    if (
      !markerStat ||
      !markerStat.isFile() ||
      markerStat.isSymbolicLink() ||
      markerStat.size > MAX_PREPARATION_MARKER_BYTES
    ) {
      continue
    }
    const rawMarker = await waitForPromiseWithSignal(readUtf8File(markerPath), signal).catch(
      () => null
    )
    const accepted = acceptMarker(rawMarker, parsed, machine, canonicalCommonDir)
    if (!accepted) {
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
      ...accepted,
      entryWorktreePath,
      hostEntryPath
    }

    const verification = {
      repoPath,
      prepRootFsPath,
      prepRootStat,
      candidate,
      machine,
      canonicalCommonDir,
      options,
      metadataOptions,
      signal
    }
    const isQuarantineSafeToDelete = (worktreePath: string, hostPath: string): Promise<boolean> =>
      verifyOrphanCandidateSafeToDelete({
        ...verification,
        treeWorktreePath: worktreePath,
        treeHostPath: hostPath,
        registeredTargetPaths: [candidate.hostEntryPath, hostPath],
        freshListing: true
      })

    // Recover any interrupted `.reclaiming-<deadPid>-<uuid>` siblings first; skip if a live reclaimer holds one.
    const quarantines = findQuarantines(entries, parsed.preparationId)
    if (quarantines.some((item) => probe.isProcessAlive(item.pid))) {
      continue
    }
    for (const staleQuarantine of quarantines) {
      const staleWorktreePath = pathApi.join(preparationRoot, staleQuarantine.name)
      const staleHostPath = resolveWorktreeHostPath(staleWorktreePath, metadataOptions)
      if (!staleHostPath || (await blockedWslDistroForPath(staleHostPath, options.wslDistro))) {
        continue
      }
      const verifyStale = () => isQuarantineSafeToDelete(staleWorktreePath, staleHostPath)
      if (!(await verifyStale())) {
        continue
      }
      await removeHostTree(staleHostPath, { signal, beforeAttempt: verifyStale }).catch(() => {})
    }

    if (!(await isOrphanPathMissing(hostEntryPath, signal))) {
      if (!(await verifyOrphanCandidateSafeToDelete(verification))) {
        continue
      }
      const quarantineName = `${parsed.preparationId}.reclaiming-${process.pid}-${randomUUID()}`
      const quarantineWorktreePath = pathApi.join(preparationRoot, quarantineName)
      const quarantineHostPath = resolveWorktreeHostPath(quarantineWorktreePath, metadataOptions)
      if (!quarantineHostPath) {
        continue
      }
      const entryFsPath = toHostFilesystemPath(candidate.hostEntryPath)
      const quarantineFsPath = toHostFilesystemPath(quarantineHostPath)
      try {
        await rename(entryFsPath, quarantineFsPath)
      } catch {
        continue
      }
      const verifyQuarantined = () =>
        isQuarantineSafeToDelete(quarantineWorktreePath, quarantineHostPath)
      if (!(await verifyQuarantined())) {
        await rename(quarantineFsPath, entryFsPath).catch(() => {})
        continue
      }
      await removeHostTree(quarantineHostPath, {
        signal,
        beforeAttempt: verifyQuarantined
      }).catch(() => {})
    }

    // Retain the ownership marker until both the original path and all `.reclaiming-*` siblings are gone.
    if (
      (await isOrphanPathMissing(candidate.hostEntryPath, signal)) &&
      !(await hasAnyReclaimingSibling(prepRootFsPath, parsed.preparationId, signal))
    ) {
      await unlinkVerifiedMarker(verification)
    }
  }
}
