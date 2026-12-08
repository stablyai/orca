import { useMemo } from 'react'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { compareFileNames } from '../../../../../../shared/file-listing/file-name-sort'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import {
  filterSourceControlPathEntries,
  getSourceControlFileFilterState,
  type SourceControlFileFilterState
} from './file-filter'
import {
  applyGitStatusEntryAreasToSourceControlTree,
  buildGitStatusSourceControlTree,
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  namespaceSourceControlTreeDirectoryKeys,
  type SourceControlTreeNode
} from '../../../../../../shared/source-control/listing/source-control-tree'
import {
  buildSourceControlDisplaySections,
  groupSourceControlEntries,
  type SourceControlDisplaySection,
  type SourceControlDisplaySectionId,
  type SourceControlEntryGroups,
  type SourceControlDisplaySectionArea
} from '../../../../../../shared/source-control/listing/source-control-section-order'
import {
  getSubmoduleExpansionKey,
  injectExpandedSubmoduleEntries,
  injectExpandedSubmoduleRows,
  type RenderableSourceControlNode,
  type RenderableSubmoduleListItem,
  type SubmoduleStatusState
} from './submodule-expansion'
import type { FlatEntry } from './use-selection'
import type { GitStatusSourceControlTreeNode } from './directory-action-paths'
import { getSubmoduleEmptyLabel, getSubmoduleLoadingLabel } from './row-layout'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useTranslate } from '@/i18n/use-translate'
import type { SourceControlChangeScope } from '../panel/change-scope'

export type SourceControlProjectedSection = SourceControlDisplaySection & {
  /** Rows matching the name filter that "Hide test files" keeps out of the list. */
  hiddenTestCount: number
}

export type SourceControlFileProjection = {
  grouped: SourceControlEntryGroups
  fileFilterState: SourceControlFileFilterState
  normalizedFilter: string
  isGitHistoryVisible: boolean
  displaySections: SourceControlProjectedSection[]
  unfilteredDisplaySectionsById: ReadonlyMap<
    SourceControlDisplaySectionId,
    SourceControlDisplaySection
  >
  filteredBranchEntries: GitBranchChangeEntry[]
  hiddenBranchTestCount: number
  scopedBranchEntries: GitBranchChangeEntry[]
  visibleTreeRowsBySection: Partial<
    Record<SourceControlDisplaySectionId, RenderableSourceControlNode[]>
  >
  visibleListRowsBySection: Partial<
    Record<SourceControlDisplaySectionId, RenderableSubmoduleListItem[]>
  >
  visibleBranchTreeRows: readonly SourceControlTreeNode<GitBranchChangeEntry, 'branch'>[]
  visibleSelectionEntries: FlatEntry[]
}

// Build only the rendered mode; gates and consumers must use the same synchronous mode prop so empty projections cannot appear.
const EMPTY_TREE_ROOTS_BY_SECTION: Readonly<
  Partial<Record<SourceControlDisplaySectionId, GitStatusSourceControlTreeNode[]>>
> = Object.freeze({})
const EMPTY_TREE_ROWS_BY_SECTION: Readonly<
  Partial<Record<SourceControlDisplaySectionId, RenderableSourceControlNode[]>>
> = Object.freeze({})
const EMPTY_LIST_ROWS_BY_SECTION: Readonly<
  Partial<Record<SourceControlDisplaySectionId, RenderableSubmoduleListItem[]>>
> = Object.freeze({})
const EMPTY_BRANCH_TREE_NODES: readonly SourceControlTreeNode<GitBranchChangeEntry, 'branch'>[] =
  Object.freeze([])
const EMPTY_BRANCH_ENTRIES: GitBranchChangeEntry[] = []
const EMPTY_DISPLAY_SECTIONS: SourceControlProjectedSection[] = []

function withoutHiddenTests<T extends { path: string }>(
  entries: T[],
  hideTestFiles: boolean,
  keepVisiblePath: string | null
): T[] {
  return hideTestFiles
    ? entries.filter((entry) => entry.path === keepVisiblePath || !isHideableTestPath(entry.path))
    : entries
}

export function useSourceControlFileProjection({
  entries,
  branchEntries,
  changeScopeKind = 'all',
  commitScopeEntries = null,
  filterQuery,
  hideTestFiles = false,
  keepVisiblePath = null,
  sourceControlGroupOrder,
  activeWorktreeId,
  worktreePath,
  isFolder,
  collapsedTreeDirs,
  expandedSubmoduleKeys,
  submoduleStatusByKey,
  sourceControlViewMode,
  collapsedSections
}: {
  entries: GitStatusEntry[]
  branchEntries: GitBranchChangeEntry[]
  /** Uncommitted hides committed rows; commit shows only that commit's files in the branch slot. */
  changeScopeKind?: SourceControlChangeScope['kind']
  commitScopeEntries?: GitBranchChangeEntry[] | null
  filterQuery: string
  hideTestFiles?: boolean
  /** The file open in the editor stays listed even when it would be hidden. */
  keepVisiblePath?: string | null
  sourceControlGroupOrder: readonly SourceControlDisplaySectionArea[]
  activeWorktreeId: string | null
  worktreePath: string | null
  isFolder: boolean
  collapsedTreeDirs: Set<string>
  expandedSubmoduleKeys: Set<string>
  submoduleStatusByKey: Record<string, SubmoduleStatusState>
  sourceControlViewMode: SourceControlViewMode
  collapsedSections: Set<string>
}): SourceControlFileProjection {
  const t = useTranslate()
  const grouped = useMemo(() => groupSourceControlEntries(entries), [entries])

  const fileFilterState = useMemo(() => getSourceControlFileFilterState(filterQuery), [filterQuery])
  const normalizedFilter = fileFilterState.normalizedFilter
  const isGitHistoryVisible = Boolean(activeWorktreeId && worktreePath && !isFolder)
  const scopedBranchEntries =
    changeScopeKind === 'all'
      ? branchEntries
      : changeScopeKind === 'commit'
        ? (commitScopeEntries ?? EMPTY_BRANCH_ENTRIES)
        : EMPTY_BRANCH_ENTRIES

  const unfilteredDisplaySections = useMemo(
    () => buildSourceControlDisplaySections(grouped, sourceControlGroupOrder),
    [grouped, sourceControlGroupOrder]
  )
  const displaySections = useMemo(
    () =>
      changeScopeKind === 'commit'
        ? EMPTY_DISPLAY_SECTIONS
        : unfilteredDisplaySections
            .map((section) => {
              const matched = filterSourceControlPathEntries(section.items, fileFilterState)
              // Never hide conflicts: they block the commit.
              const items =
                section.id === 'conflicts'
                  ? matched
                  : withoutHiddenTests(matched, hideTestFiles, keepVisiblePath)
              return { ...section, items, hiddenTestCount: matched.length - items.length }
            })
            .filter((section) => section.items.length > 0 || section.hiddenTestCount > 0),
    [changeScopeKind, fileFilterState, hideTestFiles, keepVisiblePath, unfilteredDisplaySections]
  )
  const unfilteredDisplaySectionsById = useMemo(
    () => new Map(unfilteredDisplaySections.map((section) => [section.id, section])),
    [unfilteredDisplaySections]
  )

  // Stable sorting commutes with filtering, including ties; sort once to keep collator work off keystrokes.
  const sortedBranchEntries = useMemo(
    () => [...scopedBranchEntries].sort((a, b) => compareFileNames(a.path, b.path)),
    [scopedBranchEntries]
  )
  const nameFilteredBranchEntries = useMemo(
    () => filterSourceControlPathEntries(sortedBranchEntries, fileFilterState),
    [fileFilterState, sortedBranchEntries]
  )
  const filteredBranchEntries = useMemo(
    () => withoutHiddenTests(nameFilteredBranchEntries, hideTestFiles, keepVisiblePath),
    [hideTestFiles, keepVisiblePath, nameFilteredBranchEntries]
  )

  const treeRootsBySection = useMemo(() => {
    if (sourceControlViewMode !== 'tree') {
      return EMPTY_TREE_ROOTS_BY_SECTION
    }
    const roots: Partial<Record<SourceControlDisplaySectionId, GitStatusSourceControlTreeNode[]>> =
      {}
    for (const section of displaySections) {
      const sectionRoots = compactSourceControlTree(
        buildGitStatusSourceControlTree(section.area, section.items)
      )
      // Conflict folders need section-local collapse keys even when their paths match Changes.
      roots[section.id] = applyGitStatusEntryAreasToSourceControlTree(
        section.id === 'conflicts'
          ? namespaceSourceControlTreeDirectoryKeys(sectionRoots, 'conflicts')
          : sectionRoots
      )
    }
    return roots
  }, [displaySections, sourceControlViewMode])

  const languageRevision = useUiLanguageRevision()
  const visibleTreeRowsBySection = useMemo(() => {
    if (sourceControlViewMode !== 'tree') {
      return EMPTY_TREE_ROWS_BY_SECTION
    }
    const rows: Partial<Record<SourceControlDisplaySectionId, RenderableSourceControlNode[]>> = {}
    for (const section of displaySections) {
      rows[section.id] = injectExpandedSubmoduleRows(
        flattenSourceControlTree(treeRootsBySection[section.id] ?? [], collapsedTreeDirs),
        expandedSubmoduleKeys,
        submoduleStatusByKey,
        getSubmoduleLoadingLabel(t),
        getSubmoduleEmptyLabel(t),
        collapsedTreeDirs
      )
    }
    return rows
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- placeholder labels read the UI language.
  }, [
    collapsedTreeDirs,
    displaySections,
    treeRootsBySection,
    expandedSubmoduleKeys,
    sourceControlViewMode,
    submoduleStatusByKey,
    languageRevision,
    t
  ])

  // List view needs the same lazy submodule expansion as tree view, spliced into the flat entry list.
  const visibleListRowsBySection = useMemo(() => {
    if (sourceControlViewMode !== 'list') {
      return EMPTY_LIST_ROWS_BY_SECTION
    }
    const rows: Partial<Record<SourceControlDisplaySectionId, RenderableSubmoduleListItem[]>> = {}
    for (const section of displaySections) {
      rows[section.id] = injectExpandedSubmoduleEntries(
        section.items,
        expandedSubmoduleKeys,
        submoduleStatusByKey,
        getSubmoduleLoadingLabel(t),
        getSubmoduleEmptyLabel(t)
      )
    }
    return rows
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- placeholder labels read the UI language.
  }, [
    displaySections,
    expandedSubmoduleKeys,
    sourceControlViewMode,
    submoduleStatusByKey,
    languageRevision,
    t
  ])

  const branchTreeRoots = useMemo(
    () =>
      sourceControlViewMode === 'tree'
        ? compactSourceControlTree(buildSourceControlTree('branch', filteredBranchEntries))
        : EMPTY_BRANCH_TREE_NODES,
    [filteredBranchEntries, sourceControlViewMode]
  )
  const visibleBranchTreeRows = useMemo(
    () =>
      sourceControlViewMode === 'tree'
        ? flattenSourceControlTree(branchTreeRoots, collapsedTreeDirs)
        : EMPTY_BRANCH_TREE_NODES,
    [branchTreeRoots, collapsedTreeDirs, sourceControlViewMode]
  )

  const visibleSelectionEntries = useMemo(() => {
    const arr: FlatEntry[] = []
    // Selection/ranges must read injected submodule rows so rendered children remain selectable.
    if (sourceControlViewMode === 'list') {
      for (const section of displaySections) {
        if (collapsedSections.has(section.id)) {
          continue
        }
        for (const row of visibleListRowsBySection[section.id] ?? []) {
          if (row.type === 'entry') {
            const { entry } = row
            arr.push({ key: getSubmoduleExpansionKey(entry), entry, area: entry.area })
          }
        }
      }
      return arr
    }

    for (const section of displaySections) {
      if (collapsedSections.has(section.id)) {
        continue
      }
      for (const node of visibleTreeRowsBySection[section.id] ?? []) {
        if (node.type === 'file') {
          arr.push(node)
        }
      }
    }
    return arr
  }, [
    collapsedSections,
    displaySections,
    sourceControlViewMode,
    visibleListRowsBySection,
    visibleTreeRowsBySection
  ])
  return {
    grouped,
    fileFilterState,
    normalizedFilter,
    isGitHistoryVisible,
    displaySections,
    unfilteredDisplaySectionsById,
    filteredBranchEntries,
    hiddenBranchTestCount: nameFilteredBranchEntries.length - filteredBranchEntries.length,
    scopedBranchEntries,
    visibleTreeRowsBySection,
    visibleListRowsBySection,
    visibleBranchTreeRows,
    visibleSelectionEntries
  }
}
