import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import { shouldRequestExistingFileContentReload } from '../file-ids/editor-file-ids'
import { arePullRequestDiffSnapshotsEqual } from '../git/pull-request-diff-identity'

/** The re-opened tab with the requested file shape, or null when the existing tab already matches. */
export function refreshExistingOpenFile(args: {
  existing: OpenFile
  file: Omit<OpenFile, 'id' | 'isDirty'>
  options: OpenFileOptions | undefined
  isPreview: boolean
  runtimeEnvironmentId: OpenFile['runtimeEnvironmentId']
  operationProvenance: OpenFile['operationProvenance']
}): OpenFile | null {
  const { existing, file, options, runtimeEnvironmentId, operationProvenance } = args
  // Why: a Host-mode open only focuses a writable tab; a link's path and grant must not replace its own.
  if (file.hostBrowse === true && existing.readOnly !== true) {
    return null
  }
  const updatedPreview = args.isPreview ? existing.isPreview : false
  const nextExternalSshTargetId = file.externalSshTargetId ?? existing.externalSshTargetId
  const refreshExternalSshProvenance = file.externalSshTargetId !== undefined
  const nextOperationProvenance = refreshExternalSshProvenance
    ? operationProvenance
    : (existing.operationProvenance ?? operationProvenance)
  // Why: a re-click mints a fresh grant; the old one may have expired.
  const nextGrantId = file.terminalArtifactGrantId ?? existing.terminalArtifactGrantId
  const fileContentReloadNonce = shouldRequestExistingFileContentReload(
    existing,
    file.mode,
    options
  )
    ? (existing.fileContentReloadNonce ?? 0) + 1
    : existing.fileContentReloadNonce
  // Normal open explicitly enables editing of a View Log or Explorer Host tab; read-only opens must never downgrade an already writable tab.
  const nextReadOnly = existing.readOnly === true && file.readOnly === true ? true : undefined
  // Why: a Host-mode open only focuses an existing View Log tab; it must not end its
  // live tail or make it session-only.
  const isHostOpen = file.hostBrowse === true
  const nextLiveTail = isHostOpen
    ? existing.liveTail
    : file.liveTail === true && nextReadOnly === true
      ? true
      : undefined
  const nextHostBrowse = isHostOpen ? existing.hostBrowse : undefined
  const needsExistingUpdate =
    existing.mode !== file.mode ||
    existing.diffSource !== file.diffSource ||
    existing.stagedInSubmodule !== file.stagedInSubmodule ||
    existing.branchCompare?.compareVersion !== file.branchCompare?.compareVersion ||
    existing.commitCompare?.compareVersion !== file.commitCompare?.compareVersion ||
    !arePullRequestDiffSnapshotsEqual(existing.pullRequestDiff, file.pullRequestDiff) ||
    existing.conflict?.kind !== file.conflict?.kind ||
    existing.conflict?.conflictKind !== file.conflict?.conflictKind ||
    existing.conflict?.conflictStatus !== file.conflict?.conflictStatus ||
    existing.conflictReview?.snapshotTimestamp !== file.conflictReview?.snapshotTimestamp ||
    existing.isPreview !== updatedPreview ||
    existing.language !== file.language ||
    existing.relativePath !== file.relativePath ||
    existing.worktreeId !== file.worktreeId ||
    existing.runtimeEnvironmentId !== runtimeEnvironmentId ||
    existing.externalSshTargetId !== nextExternalSshTargetId ||
    existing.terminalArtifactGrantId !== nextGrantId ||
    refreshExternalSshProvenance ||
    existing.operationProvenance !== nextOperationProvenance ||
    existing.fileContentReloadNonce !== fileContentReloadNonce ||
    existing.readOnly !== nextReadOnly ||
    existing.liveTail !== nextLiveTail ||
    existing.hostBrowse !== nextHostBrowse
  if (!needsExistingUpdate) {
    return null
  }
  return {
    ...existing,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    language: file.language,
    runtimeEnvironmentId,
    externalSshTargetId: nextExternalSshTargetId,
    terminalArtifactGrantId: nextGrantId,
    operationProvenance: nextOperationProvenance,
    mode: file.mode,
    diffSource: file.diffSource,
    branchCompare: file.branchCompare,
    commitCompare: file.commitCompare,
    pullRequestDiff: file.pullRequestDiff,
    branchOldPath: file.branchOldPath,
    stagedInSubmodule: file.stagedInSubmodule,
    combinedAlternate: file.combinedAlternate,
    combinedAreaFilter: file.combinedAreaFilter,
    commitEntriesSnapshot: file.commitEntriesSnapshot,
    conflict: file.conflict,
    skippedConflicts: file.skippedConflicts,
    conflictReview: file.conflictReview,
    isPreview: updatedPreview,
    fileContentReloadNonce,
    readOnly: nextReadOnly,
    liveTail: nextLiveTail,
    hostBrowse: nextHostBrowse
  }
}
