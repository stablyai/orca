import React, { useEffect, useRef } from 'react'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  type EditorPathMutationTarget
} from '@/lib/editor/autosave/editor-autosave'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { buildCombinedGitStatusSnapshot } from '../resolve-changes/combined-diff-git-status-signature'
import {
  getCombinedDiffFileTreeSectionKey,
  isGitStatusEntry,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'
import { withTextSavedElsewhere } from './combined-diff-section-load-state'

function loadedOrLoadingIndices(
  loadedIndicesRef: CombinedDiffSectionLoadRegistry['loadedIndicesRef'],
  loadingIndicesRef: CombinedDiffSectionLoadRegistry['loadingIndicesRef']
): Set<number> {
  return new Set([...loadedIndicesRef.current, ...loadingIndicesRef.current])
}

// Share status and disk-write watches so both apply identical eligibility rules.
export function useCombinedDiffSectionRevalidation({
  file,
  gitStatusEntries,
  hasUncommittedEntriesSnapshot,
  registry,
  requestSectionReload,
  sectionIndexByKeyRef,
  sectionEntries,
  setSections,
  shouldAutoReloadFromGitStatus,
  treeMode
}: {
  file: OpenFile
  gitStatusEntries: GitStatusEntry[]
  hasUncommittedEntriesSnapshot: boolean
  registry: Pick<
    CombinedDiffSectionLoadRegistry,
    'loadedIndicesRef' | 'loadingIndicesRef' | 'pendingIndexOidReloadsRef' | 'sectionsRef'
  >
  requestSectionReload: (index: number, pinnedIndexOid?: string) => void
  sectionIndexByKeyRef: React.RefObject<ReadonlyMap<string, number>>
  // Use stable entry paths for status signatures so progressive content loads cannot trigger full rescans.
  sectionEntries: readonly CombinedDiffFileTreeEntry[]
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  shouldAutoReloadFromGitStatus: boolean
  treeMode: CombinedDiffFileTreeMode
}): string {
  const { loadedIndicesRef, loadingIndicesRef, pendingIndexOidReloadsRef, sectionsRef } = registry
  const statusSnapshot = React.useMemo(() => {
    if (!shouldAutoReloadFromGitStatus) {
      return null
    }
    return buildCombinedGitStatusSnapshot(sectionEntries, gitStatusEntries)
  }, [gitStatusEntries, sectionEntries, shouldAutoReloadFromGitStatus])
  const previousStatusSnapshotRef = useRef<ReturnType<
    typeof buildCombinedGitStatusSnapshot
  > | null>(null)

  useEffect(() => {
    if (statusSnapshot === null) {
      previousStatusSnapshotRef.current = null
      return
    }
    const previousStatusSnapshot = previousStatusSnapshotRef.current
    previousStatusSnapshotRef.current = statusSnapshot
    if (
      previousStatusSnapshot === null ||
      previousStatusSnapshot.signature === statusSnapshot.signature
    ) {
      return
    }
    for (const index of loadedOrLoadingIndices(loadedIndicesRef, loadingIndicesRef)) {
      const path = sectionEntries[index]?.path
      if (
        path !== undefined &&
        previousStatusSnapshot.pathSignatures.get(path) !== statusSnapshot.pathSignatures.get(path)
      ) {
        requestSectionReload(index)
      }
    }
  }, [loadedIndicesRef, loadingIndicesRef, requestSectionReload, sectionEntries, statusSnapshot])

  const snapshotIndexOids = React.useMemo(() => {
    if (!hasUncommittedEntriesSnapshot || (treeMode !== 'all' && treeMode !== 'uncommitted')) {
      return null
    }
    // Staged and unstaged rows of a path share its index oid, so one entry covers both sections.
    const oids = new Map<string, string>()
    for (const entry of gitStatusEntries) {
      if (entry.indexOid !== undefined) {
        oids.set(entry.path, entry.indexOid)
      }
    }
    return oids
  }, [gitStatusEntries, hasUncommittedEntriesSnapshot, treeMode])
  const previousSnapshotIndexOidsRef = useRef<ReadonlyMap<string, string> | null>(null)

  useEffect(() => {
    const previous = previousSnapshotIndexOidsRef.current
    previousSnapshotIndexOidsRef.current = snapshotIndexOids
    if (!previous || !snapshotIndexOids || previous === snapshotIndexOids) {
      return
    }
    // A deferred pinned reload must move to the newest oid, or its mount discards the fresh body.
    const indices = loadedOrLoadingIndices(loadedIndicesRef, loadingIndicesRef)
    for (const index of pendingIndexOidReloadsRef.current.keys()) {
      indices.add(index)
    }
    for (const index of indices) {
      const entry = sectionEntries[index]
      if (!entry || !isGitStatusEntry(entry)) {
        continue
      }
      const previousOid = previous.get(entry.path)
      const nextOid = snapshotIndexOids.get(entry.path)
      // Staging (including `git add -p`) rewrites the index without changing the file or status
      // letters. A missing row, such as after a commit, must not replace the review with an empty diff.
      if (previousOid !== undefined && nextOid !== undefined && previousOid !== nextOid) {
        requestSectionReload(index, nextOid)
      }
    }
  }, [
    loadedIndicesRef,
    loadingIndicesRef,
    pendingIndexOidReloadsRef,
    requestSectionReload,
    sectionEntries,
    snapshotIndexOids
  ])

  useEffect(() => {
    if (treeMode !== 'all' && treeMode !== 'uncommitted') {
      return
    }
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<EditorPathMutationTarget>).detail
      if (!detail || detail.documentPath || detail.worktreeId !== file.worktreeId) {
        return
      }
      const hasRuntimeOwnerFilter = Object.hasOwn(detail, 'runtimeEnvironmentId')
      const targetRuntimeOwner = detail.runtimeEnvironmentId?.trim() || null
      const fileRuntimeOwner = file.runtimeEnvironmentId?.trim() || null
      if (hasRuntimeOwnerFilter && targetRuntimeOwner !== fileRuntimeOwner) {
        return
      }
      for (const area of ['unstaged', 'staged', 'untracked'] as const) {
        const key = getCombinedDiffFileTreeSectionKey('uncommitted', {
          path: detail.relativePath,
          status: 'modified',
          area
        })
        const index = sectionIndexByKeyRef.current.get(key)
        if (index !== undefined) {
          const section = sectionsRef.current[index]
          const { savedContent } = detail
          if (section && savedContent !== undefined) {
            const saved = withTextSavedElsewhere(section, savedContent)
            // A read under way may predate the save.
            if (saved && (area === 'staged' || !loadingIndicesRef.current.has(index))) {
              if (saved !== section) {
                setSections((prev) =>
                  prev.map((item, i) =>
                    i === index
                      ? ((item === section ? saved : withTextSavedElsewhere(item, savedContent)) ??
                        item)
                      : item
                  )
                )
              }
              continue
            }
          }
          // The file itself changed, so its new text outranks the review taken over from a closed tab.
          if (section?.unreadSinceReopen) {
            setSections((prev) =>
              prev.map((section, i) =>
                i === index ? { ...section, unreadSinceReopen: undefined } : section
              )
            )
          }
          requestSectionReload(index)
        }
      }
    }
    window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, handler as EventListener)
    return () =>
      window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, handler as EventListener)
  }, [
    file.runtimeEnvironmentId,
    file.worktreeId,
    loadingIndicesRef,
    requestSectionReload,
    sectionIndexByKeyRef,
    sectionsRef,
    setSections,
    treeMode
  ])

  useEffect(() => {
    if (treeMode !== 'all' && treeMode !== 'uncommitted') {
      return
    }
    // Watch-gap resync has no paths and must refresh loaded snapshot-backed sections too; storm overflow only refreshes status.
    const handler = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
      const { payload, runtimeEnvironmentId } = event.detail
      if (
        (runtimeEnvironmentId?.trim() || null) !== (file.runtimeEnvironmentId?.trim() || null) ||
        normalizeRuntimePathForComparison(payload.worktreePath) !==
          normalizeRuntimePathForComparison(file.filePath) ||
        payload.resync !== true
      ) {
        return
      }
      // Retry in-flight reads too; they may have started before the missed write.
      for (const index of loadedOrLoadingIndices(loadedIndicesRef, loadingIndicesRef)) {
        requestSectionReload(index)
      }
    }
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handler)
    return () => window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handler)
  }, [
    file.filePath,
    file.runtimeEnvironmentId,
    loadedIndicesRef,
    loadingIndicesRef,
    requestSectionReload,
    treeMode
  ])

  return statusSnapshot?.signature ?? ''
}
