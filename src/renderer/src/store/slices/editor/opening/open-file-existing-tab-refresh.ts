import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import { shouldRequestExistingFileContentReload } from '../file-ids/editor-file-ids'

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
  const updatedPreview = args.isPreview ? existing.isPreview : false
  const nextExternalSshTargetId = file.externalSshTargetId ?? existing.externalSshTargetId
  const refreshExternalSshProvenance = file.externalSshTargetId !== undefined
  const nextOperationProvenance = refreshExternalSshProvenance
    ? operationProvenance
    : (existing.operationProvenance ?? operationProvenance)
  const {
    scopeChanged,
    grantId: nextGrantId,
    readOnly: nextReadOnly,
    liveTail: nextLiveTail
  } = reopenedFileAccess(existing, file)
  const fileContentReloadNonce =
    scopeChanged || shouldRequestExistingFileContentReload(existing, file.mode, options)
      ? (existing.fileContentReloadNonce ?? 0) + 1
      : existing.fileContentReloadNonce
  const needsExistingUpdate =
    existing.mode !== file.mode ||
    existing.diffSource !== file.diffSource ||
    existing.stagedInSubmodule !== file.stagedInSubmodule ||
    existing.branchCompare?.compareVersion !== file.branchCompare?.compareVersion ||
    existing.commitCompare?.compareVersion !== file.commitCompare?.compareVersion ||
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
    scopeChanged ||
    existing.liveTail !== nextLiveTail
  if (!needsExistingUpdate) {
    return null
  }
  return {
    ...existing,
    relativePath: file.relativePath,
    ...(file.hostAuthorizedPath ? { hostAuthorizedPath: true } : {}),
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
    liveTail: nextLiveTail
  }
}

type ReopenedFileAccess = Pick<
  OpenFile,
  'terminalArtifactGrantId' | 'hostAuthorizedPath' | 'readOnly' | 'liveTail'
>

function reopenedFileAccess(existing: ReopenedFileAccess, file: ReopenedFileAccess) {
  const scopeChanged = file.hostAuthorizedPath === true && !existing.hostAuthorizedPath
  // Only the scoped loader or save path can attach a restricted grant to a reopened tab.
  const grantId = scopeChanged
    ? undefined
    : existing.hostAuthorizedPath
      ? existing.terminalArtifactGrantId
      : (file.terminalArtifactGrantId ?? existing.terminalArtifactGrantId)
  // Ordinary reopens can enable editing of logs. Scoped reopens keep existing read-only access.
  const scoped = file.hostAuthorizedPath ?? existing.hostAuthorizedPath
  const readOnly =
    existing.readOnly === true && (file.readOnly === true || scoped) ? true : undefined
  const liveTail =
    readOnly && (file.liveTail === true || (scoped && existing.liveTail)) ? true : undefined
  return { scopeChanged, grantId, readOnly, liveTail }
}
