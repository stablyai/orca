import React from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitBranchChangeEntry } from '#shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import type { CombinedDiffFileTreeMode } from './combined-diff-section-identity'
import {
  appendMissingUncommittedEntries,
  getCombinedBranchEntries,
  getCombinedUncommittedEntries,
  resolveCombinedUncommittedSnapshotEntries,
  shouldAutoReloadCombinedDiffFromGitStatus
} from './combined-diff-entries'
import { getRetainedResolvedSnapshotEntries } from './combined-diff-git-status-signature'
import { hasUnsavedEdit, holdsDiffReview } from '../load-sections/combined-diff-section-load-state'
import {
  followSectionFiles,
  getListedSnapshotRows,
  type ListedSnapshotRow
} from './follow-section-files'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { CombinedDiffViewSeed } from '../remember-view/combined-diff-view-seed'

// Stable empty arrays prevent selector invalidation on unchanged reads.
export const EMPTY_GIT_STATUS_ENTRIES: GitStatusEntry[] = []
export const EMPTY_GIT_BRANCH_ENTRIES: GitBranchChangeEntry[] = []

export type CombinedDiffEntrySet = {
  allEntries: (GitStatusEntry | GitBranchChangeEntry)[]
  branchCompare: NonNullable<OpenFile['branchCompare']> | null
  commitCompare: NonNullable<OpenFile['commitCompare']> | null
  commitEntries: GitBranchChangeEntry[]
  entries: (GitStatusEntry | GitBranchChangeEntry)[]
  entrySignature: string
  hasUncommittedEntriesSnapshot: boolean
  isAllMode: boolean
  isBranchMode: boolean
  isCommitMode: boolean
  renderableBranchEntries: GitBranchChangeEntry[]
  shouldAutoReloadFromGitStatus: boolean
  treeMode: CombinedDiffFileTreeMode
  uncommittedEntries: GitStatusEntry[]
}

export function useCombinedDiffEntrySet({
  file,
  gitStatusEntries,
  liveBranchEntries,
  sectionsRef,
  viewSeed,
  viewSeedConsumed
}: {
  file: OpenFile
  gitStatusEntries: GitStatusEntry[]
  liveBranchEntries: GitBranchChangeEntry[]
  sectionsRef: React.RefObject<DiffSection[]>
  viewSeed: CombinedDiffViewSeed
  /** Set once restore has built this viewer's sections; from then on drafts come from them. */
  viewSeedConsumed: boolean
}): CombinedDiffEntrySet {
  const isBranchMode = file.diffSource === 'combined-branch'
  const isCommitMode = file.diffSource === 'combined-commit'
  const isAllMode = file.diffSource === 'combined-all'
  const branchCompare =
    file.branchCompare?.baseOid && file.branchCompare.headOid && file.branchCompare.mergeBase
      ? file.branchCompare
      : null
  const commitCompare = file.commitCompare?.commitOid ? file.commitCompare : null

  // Tab-open snapshots prevent commits from rebuilding sections and discarding loaded content.
  const snapshotEntries = React.useMemo(
    () => file.uncommittedEntriesSnapshot?.filter((e) => e.conflictStatus !== 'unresolved'),
    [file.uncommittedEntriesSnapshot]
  )
  const statusHostId = useAppStoreEntry('gitStatusHostByWorktree', file.worktreeId)
  const isStatusComplete = !useAppStoreEntry('gitStatusHugeByWorktree', file.worktreeId)
  const ownerHostId =
    file.operationProvenance?.generation.route.executionHostId ?? file.sourceControlOwnerHostId
  const isOwnStatus = ownerHostId !== undefined && ownerHostId === statusHostId
  const shownSnapshotRef = React.useRef<OpenFile['uncommittedEntriesSnapshot']>(undefined)
  React.useLayoutEffect(() => {
    shownSnapshotRef.current = file.uncommittedEntriesSnapshot
  }, [file.uncommittedEntriesSnapshot])
  // Consult current load state only when Git status changes; row loads must not rebuild the snapshot list.
  const uncommittedEntries = React.useMemo(
    () =>
      resolveUncommittedEntries(sectionsRef.current, {
        areaFilter: file.combinedAreaFilter,
        gitStatusEntries,
        isOwnStatus,
        isStatusComplete,
        // Clicking View all again starts a new list.
        listedRows:
          shownSnapshotRef.current === file.uncommittedEntriesSnapshot
            ? getListedSnapshotRows(sectionsRef.current, holdsDiffReview)
            : [],
        seedListedRows: viewSeed.listedRows,
        seedUnsavedEntries:
          viewSeedConsumed || viewSeed.unsavedEntries.length === 0 ? null : viewSeed.unsavedEntries,
        snapshotEntries
      }),
    [
      snapshotEntries,
      gitStatusEntries,
      file.combinedAreaFilter,
      file.uncommittedEntriesSnapshot,
      isOwnStatus,
      isStatusComplete,
      sectionsRef,
      viewSeed,
      viewSeedConsumed
    ]
  )
  const branchEntries = React.useMemo<GitBranchChangeEntry[]>(() => {
    return getCombinedBranchEntries(file.branchEntriesSnapshot, liveBranchEntries)
  }, [file.branchEntriesSnapshot, liveBranchEntries])
  const renderableBranchEntries = React.useMemo(
    () => (branchCompare ? branchEntries : []),
    [branchCompare, branchEntries]
  )
  const commitEntries = React.useMemo<GitBranchChangeEntry[]>(
    () => file.commitEntriesSnapshot ?? [],
    [file.commitEntriesSnapshot]
  )
  const allEntries = React.useMemo(
    () => [...uncommittedEntries, ...renderableBranchEntries],
    [renderableBranchEntries, uncommittedEntries]
  )
  const entries = isAllMode
    ? allEntries
    : isBranchMode
      ? renderableBranchEntries
      : isCommitMode
        ? commitEntries
        : uncommittedEntries
  const treeMode = isAllMode
    ? 'all'
    : isBranchMode
      ? 'branch'
      : isCommitMode
        ? 'commit'
        : 'uncommitted'
  const hasUncommittedEntriesSnapshot = file.uncommittedEntriesSnapshot !== undefined
  const shouldAutoReloadFromGitStatus = shouldAutoReloadCombinedDiffFromGitStatus({
    mode: treeMode,
    hasUncommittedEntriesSnapshot
  })
  const entrySignature = React.useMemo(
    () =>
      JSON.stringify({
        mode: file.diffSource,
        areaFilter: file.combinedAreaFilter ?? null,
        compareVersion: file.branchCompare?.compareVersion ?? null,
        commitVersion: file.commitCompare?.compareVersion ?? null,
        compare:
          isBranchMode && branchCompare
            ? {
                baseOid: branchCompare.baseOid,
                headOid: branchCompare.headOid,
                mergeBase: branchCompare.mergeBase
              }
            : null,
        commit:
          isCommitMode && commitCompare
            ? {
                commitOid: commitCompare.commitOid,
                parentOid: commitCompare.parentOid ?? null
              }
            : null,
        entries: entries.map((entry) => ({
          path: entry.path,
          status: entry.status,
          oldPath: entry.oldPath ?? null,
          area: 'area' in entry ? entry.area : null,
          added: 'added' in entry ? (entry.added ?? null) : null,
          removed: 'removed' in entry ? (entry.removed ?? null) : null
        }))
      }),
    [
      branchCompare,
      commitCompare,
      entries,
      file.branchCompare?.compareVersion,
      file.combinedAreaFilter,
      file.commitCompare?.compareVersion,
      file.diffSource,
      isBranchMode,
      isCommitMode
    ]
  )

  return {
    allEntries,
    branchCompare,
    commitCompare,
    commitEntries,
    entries,
    entrySignature,
    hasUncommittedEntriesSnapshot,
    isAllMode,
    isBranchMode,
    isCommitMode,
    renderableBranchEntries,
    shouldAutoReloadFromGitStatus,
    treeMode,
    uncommittedEntries
  }
}

// Why: staging a file must not swap its unsaved edits for the staged diff; a reopened tab
// resolves its rows before its remembered sections are back, so the seed lists them until then.
function resolveUncommittedEntries(
  liveSections: readonly DiffSection[],
  {
    areaFilter,
    gitStatusEntries,
    isOwnStatus,
    isStatusComplete,
    listedRows,
    seedListedRows,
    seedUnsavedEntries,
    snapshotEntries
  }: {
    areaFilter: OpenFile['combinedAreaFilter']
    gitStatusEntries: GitStatusEntry[]
    isOwnStatus: boolean
    isStatusComplete: boolean
    listedRows: ListedSnapshotRow[]
    seedListedRows: ListedSnapshotRow[]
    seedUnsavedEntries: GitStatusEntry[] | null
    snapshotEntries: GitStatusEntry[] | undefined
  }
): GitStatusEntry[] {
  const unsavedEntries =
    seedUnsavedEntries ?? getRetainedResolvedSnapshotEntries(liveSections.filter(hasUnsavedEdit))
  const isMounted = liveSections.length > 0
  const rows = isMounted ? listedRows : seedListedRows
  const resolved = snapshotEntries
    ? resolveCombinedUncommittedSnapshotEntries(
        followSectionFiles(snapshotEntries, {
          areaFilter,
          liveEntries: gitStatusEntries,
          listedRows: rows,
          isOwnStatus,
          isStatusComplete,
          isMounted
        }),
        unsavedEntries.length > 0 ? [...gitStatusEntries, ...unsavedEntries] : gitStatusEntries,
        isMounted ? getRetainedResolvedSnapshotEntries(liveSections) : rows.map((row) => row.entry)
      )
    : getCombinedUncommittedEntries(gitStatusEntries, areaFilter)
  return appendMissingUncommittedEntries(resolved, unsavedEntries)
}
