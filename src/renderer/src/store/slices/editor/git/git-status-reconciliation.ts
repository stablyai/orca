import { translate } from '@/i18n/i18n'
import type {
  GitConflictKind,
  GitStatusEntry,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { nestedRepoKey } from '#shared/git/nested-repo/nested-repo-paths'
import { stagedRenameSource } from '../../../../../../shared/git/status/git-status-staged-rename-source'
import type { BranchCompareLike, CommitCompareLike, OpenFile } from '../types/open-file'
import type {
  BranchCompareSnapshot,
  CommitCompareSnapshot,
  OpenConflictMetadata
} from '../../../../../../shared/editor/views/editor-tab-view-types'

export function getCompareVersion(
  compare: Pick<BranchCompareLike, 'baseOid' | 'headOid' | 'mergeBase'>
): string {
  return [
    compare.baseOid ?? 'no-base',
    compare.headOid ?? 'no-head',
    compare.mergeBase ?? 'no-merge-base'
  ].join(':')
}

export function toBranchCompareSnapshot(compare: BranchCompareLike): BranchCompareSnapshot {
  return {
    baseRef: compare.baseRef,
    baseOid: compare.baseOid,
    compareRef: compare.compareRef,
    headOid: compare.headOid,
    mergeBase: compare.mergeBase,
    compareVersion: getCompareVersion(compare)
  }
}

export function toCommitCompareSnapshot(
  compare: CommitCompareLike,
  subject?: string,
  message?: string,
  repoSubpath = compare.repoSubpath
): CommitCompareSnapshot {
  const version = `${compare.parentOid ?? 'empty-tree'}:${compare.commitOid}`
  return {
    commitOid: compare.commitOid,
    parentOid: compare.parentOid,
    compareRef: compare.compareRef,
    baseRef: compare.baseRef,
    // A nested clone can hold the same oids as the outer repo; its tabs stay distinct.
    compareVersion: nestedRepoKey(repoSubpath, version),
    ...(repoSubpath ? { repoSubpath } : {}),
    subject:
      subject ??
      ('subject' in compare && typeof compare.subject === 'string' ? compare.subject : undefined),
    message:
      message ??
      ('message' in compare && typeof compare.message === 'string' ? compare.message : undefined)
  }
}

// Why: with `keepEditable`, a tab whose file is deleted on disk keeps its text; a placeholder would hide it.
export function toOpenConflictMetadata(
  entry: GitStatusEntry,
  keepEditable = false
): OpenConflictMetadata | undefined {
  if (!entry.conflictKind || !entry.conflictStatus || !entry.conflictStatusSource) {
    return undefined
  }

  // A submodule is a folder, so there is no text to edit.
  return keepEditable || (entry.status !== 'deleted' && !entry.submodule)
    ? {
        kind: 'conflict-editable',
        conflictKind: entry.conflictKind,
        conflictStatus: entry.conflictStatus,
        conflictStatusSource: entry.conflictStatusSource
      }
    : {
        kind: 'conflict-placeholder',
        conflictKind: entry.conflictKind,
        conflictStatus: entry.conflictStatus,
        conflictStatusSource: entry.conflictStatusSource,
        message: translate(
          'auto.store.slices.editor.dcb521ed29',
          'This file is in a conflict state, but no working-tree file is available to edit.'
        ),
        guidance: translate(
          'auto.store.slices.editor.conflictPlaceholderGuidance',
          'Resolve the conflict in Git or restore one side before reopening it.'
        )
      }
}

// Why: conflict state and the index blob can change without the base status changing, so compare them too.
export function areGitStatusEntriesEqual(prev: GitStatusEntry[], next: GitStatusEntry[]): boolean {
  return (
    prev.length === next.length &&
    prev.every(
      (entry, index) =>
        entry.path === next[index].path &&
        entry.status === next[index].status &&
        entry.area === next[index].area &&
        entry.oldPath === next[index].oldPath &&
        entry.indexOid === next[index].indexOid &&
        entry.indexMode === next[index].indexMode &&
        entry.executableBitChange === next[index].executableBitChange &&
        Boolean(entry.submodule) === Boolean(next[index].submodule) &&
        entry.submodule?.commitChanged === next[index].submodule?.commitChanged &&
        entry.submodule?.trackedChanges === next[index].submodule?.trackedChanges &&
        entry.submodule?.untrackedChanges === next[index].submodule?.untrackedChanges &&
        entry.submodule?.restoreRecurses === next[index].submodule?.restoreRecurses &&
        entry.conflictKind === next[index].conflictKind &&
        entry.conflictStatus === next[index].conflictStatus &&
        entry.conflictStatusSource === next[index].conflictStatusSource &&
        entry.added === next[index].added &&
        entry.removed === next[index].removed
    )
  )
}

export function areTrackedConflictMapsEqual(
  prev: Record<string, GitConflictKind>,
  next: Record<string, GitConflictKind>
): boolean {
  const prevKeys = Object.keys(prev)
  const nextKeys = Object.keys(next)
  return prevKeys.length === nextKeys.length && prevKeys.every((key) => prev[key] === next[key])
}

export function areUpstreamStatusesEqual(
  prev: GitUpstreamStatus | undefined,
  next: GitUpstreamStatus
): boolean {
  return (
    prev !== undefined &&
    prev.hasUpstream === next.hasUpstream &&
    prev.upstreamName === next.upstreamName &&
    prev.ahead === next.ahead &&
    prev.behind === next.behind &&
    prev.hasConfiguredPushTarget === next.hasConfiguredPushTarget &&
    prev.behindCommitsArePatchEquivalent === next.behindCommitsArePatchEquivalent &&
    prev.hasPatchIdCollision === next.hasPatchIdCollision &&
    prev.pullFastForwardOnly === next.pullFastForwardOnly &&
    prev.pushesToUpstream === next.pushesToUpstream &&
    prev.headOid === next.headOid &&
    prev.upstreamOid === next.upstreamOid &&
    prev.formerBranchTip === next.formerBranchTip
  )
}

/** The conflict of a file that was opened from elsewhere than the list of conflicts, or before it began. */
export function conflictOfOpenedFile(
  file: Pick<OpenFile, 'mode' | 'readOnly'>,
  entry: GitStatusEntry | undefined
): OpenConflictMetadata | undefined {
  if (!entry || file.mode !== 'edit' || file.readOnly) {
    return undefined
  }
  const conflict = toOpenConflictMetadata(entry)
  // Without a file to edit, what the tab shows is better than a placeholder.
  return conflict?.kind === 'conflict-editable' ? conflict : undefined
}

export function reconcileOpenFilesForStatus(
  openFiles: OpenFile[],
  worktreeId: string,
  nextEntries: GitStatusEntry[],
  statusIsComplete: boolean,
  /** Told of a tab to leave as it is for now; the conflict view would unmount its editor. */
  deferConflict: (file: OpenFile) => boolean
): OpenFile[] {
  let entriesByPath: Map<string, GitStatusEntry> | undefined
  let stagedEntriesByPath: Map<string, GitStatusEntry> | undefined
  let hasConflicts: boolean | undefined
  let changed = false

  const nextOpenFiles = openFiles.flatMap((originalFile) => {
    let file = originalFile
    if (file.worktreeId !== worktreeId) {
      return [file]
    }

    if (
      file.mode === 'conflict-review' ||
      file.mode === 'check-details' ||
      file.mode === 'git-graph'
    ) {
      return [file]
    }

    if (file.mode === 'diff' && file.diffSource === 'staged') {
      if (!stagedEntriesByPath) {
        stagedEntriesByPath = new Map()
        for (const entry of nextEntries) {
          if (entry.area === 'staged') {
            stagedEntriesByPath.set(entry.path, entry)
          }
        }
      }
      const entry = stagedEntriesByPath.get(file.relativePath)
      if (entry) {
        const oldPath = stagedRenameSource(entry)
        if (file.branchOldPath !== oldPath) {
          changed = true
          file = { ...file, branchOldPath: oldPath }
        }
      }
    }

    // Most refreshes have no conflicts and need no status-path index.
    if (!file.conflict) {
      hasConflicts ??= nextEntries.some((entry) => entry.conflictStatus)
      if (!hasConflicts) {
        return [file]
      }
    }
    entriesByPath ??= new Map(nextEntries.map((entry) => [entry.path, entry]))
    const entry = entriesByPath.get(file.relativePath)

    if (!file.conflict) {
      const conflict = conflictOfOpenedFile(file, entry)
      if (!conflict || deferConflict(file)) {
        return [file]
      }
      changed = true
      return [{ ...file, conflict }]
    }

    // Why: a capped snapshot cannot prove that an omitted conflict was resolved.
    if (!entry && !statusIsComplete) {
      return [file]
    }

    if (!entry || !entry.conflictKind || !entry.conflictStatus || !entry.conflictStatusSource) {
      changed = true
      return file.conflict.kind === 'conflict-placeholder' && !file.isDirty
        ? []
        : [{ ...file, conflict: undefined }]
    }

    const nextConflict = toOpenConflictMetadata(
      entry,
      file.isDirty || file.conflict.kind === 'conflict-editable'
    )
    if (!nextConflict) {
      return [file]
    }

    if (
      file.conflict.kind === nextConflict.kind &&
      file.conflict.conflictKind === nextConflict.conflictKind &&
      file.conflict.conflictStatus === nextConflict.conflictStatus &&
      file.conflict.conflictStatusSource === nextConflict.conflictStatusSource &&
      file.conflict.message === nextConflict.message &&
      file.conflict.guidance === nextConflict.guidance
    ) {
      return [file]
    }

    changed = true
    return [{ ...file, conflict: nextConflict }]
  })

  return changed ? nextOpenFiles : openFiles
}
