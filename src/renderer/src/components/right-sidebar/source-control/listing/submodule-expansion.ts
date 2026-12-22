import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlSectionArea } from '../../../../../../shared/source-control/listing/source-control-section-order'
import {
  buildGitStatusSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  type SourceControlTreeNode
} from '../../../../../../shared/source-control/listing/source-control-tree'
import { matchesSourceControlFileFilter, type SourceControlFileFilterState } from './file-filter'

export type SubmoduleSectionTreeNode = SourceControlTreeNode<
  GitStatusEntry,
  SourceControlSectionArea
>

/** Keep loading/empty/error placeholders distinct from real nodes so they cannot enter selection or bulk path collection. */
export type SubmodulePlaceholderNode = {
  type: 'submodule-placeholder'
  key: string
  submodulePath: string
  depth: number
  state: 'loading' | 'empty' | 'error' | 'truncated'
  message?: string
}

export type RenderableSourceControlNode = SubmoduleSectionTreeNode | SubmodulePlaceholderNode

export type SubmoduleStatusState =
  | { status: 'loading' }
  | { status: 'loaded'; entries: GitStatusEntry[]; didHitLimit?: boolean }
  | { status: 'error'; error: string }

export function getSubmoduleExpansionKey(entry: Pick<GitStatusEntry, 'area' | 'path'>): string {
  return `${entry.area}::${entry.path}`
}

export function parseSubmoduleExpansionKey(
  key: string
): { area: GitStatusEntry['area']; path: string } | null {
  const separatorIndex = key.indexOf('::')
  if (separatorIndex <= 0) {
    return null
  }
  const area = key.slice(0, separatorIndex)
  if (area !== 'staged' && area !== 'unstaged' && area !== 'untracked') {
    return null
  }
  const path = key.slice(separatorIndex + 2)
  return path ? { area, path } : null
}

/** Expand dirtiness into inner status and moved gitlinks into commit diffs; already-inner rows never recurse. */
export function isExpandableSubmoduleEntry(entry: GitStatusEntry): boolean {
  const submodule = entry.submodule
  if (!submodule || entry.submoduleRoot) {
    return false
  }
  return submodule.commitChanged || submodule.trackedChanges || submodule.untrackedChanges
}

/** Stamp inner paths/read-only ownership; staged gitlinks force staged diffs, while worktree rows retain inner areas. */
export function buildSubmoduleChildEntry(
  submodulePath: string,
  innerEntry: GitStatusEntry,
  parentArea: GitStatusEntry['area'] = innerEntry.area
): GitStatusEntry {
  const area = parentArea === 'staged' ? 'staged' : innerEntry.area
  return {
    ...innerEntry,
    path: `${submodulePath}/${innerEntry.path}`,
    ...(innerEntry.oldPath ? { oldPath: `${submodulePath}/${innerEntry.oldPath}` } : {}),
    area,
    submoduleRoot: submodulePath
  }
}

export function buildSubmoduleChildNodes(
  parent: SubmoduleSectionTreeNode & { type: 'file' },
  innerEntries: GitStatusEntry[]
): SubmoduleSectionTreeNode[] {
  const { path: submodulePath, area } = parent.entry
  const depthOffset = parent.depth + 1
  const rawTree = compactSourceControlTree(buildGitStatusSourceControlTree(area, innerEntries))

  function remapNode(node: (typeof rawTree)[number]): SubmoduleSectionTreeNode {
    if (node.type === 'directory') {
      const path = `${submodulePath}/${node.path}`
      return {
        type: 'directory',
        key: `submodule-dir::${area}::${path}`,
        name: node.name,
        path,
        area,
        depth: node.depth + depthOffset,
        fileCount: node.fileCount,
        children: node.children.map(remapNode)
      }
    }
    const childEntry = buildSubmoduleChildEntry(submodulePath, node.entry, area)
    return {
      type: 'file',
      key: `${childEntry.area}::${childEntry.path}`,
      name: node.name,
      path: childEntry.path,
      entry: childEntry,
      area: childEntry.area,
      depth: node.depth + depthOffset
    }
  }
  return rawTree.map(remapNode)
}

// Keyed on the loaded entries array so filter keystrokes, collapse toggles and other submodules' polls skip the collator.
const childTreeCache = new WeakMap<
  readonly GitStatusEntry[],
  { parentKey: string; depth: number; nodes: SubmoduleSectionTreeNode[] }
>()

function getCachedSubmoduleChildNodes(
  parent: SubmoduleSectionTreeNode & { type: 'file' },
  innerEntries: GitStatusEntry[]
): SubmoduleSectionTreeNode[] {
  const cached = childTreeCache.get(innerEntries)
  if (cached && cached.parentKey === parent.key && cached.depth === parent.depth) {
    return cached.nodes
  }
  const nodes = buildSubmoduleChildNodes(parent, innerEntries)
  childTreeCache.set(innerEntries, { parentKey: parent.key, depth: parent.depth, nodes })
  return nodes
}

export type RenderableSubmoduleListItem =
  | { type: 'entry'; entry: GitStatusEntry }
  | SubmodulePlaceholderNode

/** Inject lazy children into flat entries, mirroring tree-row expansion. */
export function injectExpandedSubmoduleEntries(
  entries: readonly GitStatusEntry[],
  expandedSubmoduleKeys: ReadonlySet<string>,
  submoduleStatusByKey: Readonly<Record<string, SubmoduleStatusState>>,
  loadingMessage: string,
  emptyMessage: string,
  fileFilter?: SourceControlFileFilterState
): RenderableSubmoduleListItem[] {
  const result: RenderableSubmoduleListItem[] = []
  for (const entry of entries) {
    result.push({ type: 'entry', entry })
    if (!isExpandableSubmoduleEntry(entry)) {
      continue
    }
    const expansionKey = getSubmoduleExpansionKey(entry)
    if (!expandedSubmoduleKeys.has(expansionKey)) {
      continue
    }
    const submodulePath = entry.path
    const state = submoduleStatusByKey[expansionKey]
    if (!state || state.status === 'loading') {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-loading::${entry.area}::${submodulePath}`,
        submodulePath,
        depth: 1,
        state: 'loading',
        message: loadingMessage
      })
      continue
    }
    if (state.status === 'error') {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-error::${entry.area}::${submodulePath}`,
        submodulePath,
        depth: 1,
        state: 'error',
        message: state.error
      })
      continue
    }
    if (state.entries.length === 0) {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-empty::${entry.area}::${submodulePath}`,
        submodulePath,
        depth: 1,
        state: 'empty',
        message: emptyMessage
      })
      continue
    }
    for (const innerEntry of state.entries) {
      const childEntry = buildSubmoduleChildEntry(submodulePath, innerEntry, entry.area)
      if (fileFilter?.isActive && !matchesSourceControlFileFilter(childEntry.path, fileFilter)) {
        continue
      }
      result.push({
        type: 'entry',
        entry: childEntry
      })
    }
    if (state.didHitLimit) {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-truncated::${entry.area}::${submodulePath}`,
        submodulePath,
        depth: 1,
        state: 'truncated'
      })
    }
  }
  return result
}

/** Expand only requested submodules so parent status polling never recurses. */
export function injectExpandedSubmoduleRows(
  nodes: SubmoduleSectionTreeNode[],
  expandedSubmoduleKeys: ReadonlySet<string>,
  submoduleStatusByKey: Readonly<Record<string, SubmoduleStatusState>>,
  loadingMessage: string,
  emptyMessage: string,
  collapsedDirectoryKeys: ReadonlySet<string>,
  fileFilter?: SourceControlFileFilterState
): RenderableSourceControlNode[] {
  const result: RenderableSourceControlNode[] = []
  for (const node of nodes) {
    result.push(node)
    if (
      node.type !== 'file' ||
      !isExpandableSubmoduleEntry(node.entry) ||
      !expandedSubmoduleKeys.has(getSubmoduleExpansionKey(node.entry))
    ) {
      continue
    }
    const submodulePath = node.entry.path
    const state = submoduleStatusByKey[getSubmoduleExpansionKey(node.entry)]
    if (!state || state.status === 'loading') {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-loading::${node.area}::${submodulePath}`,
        submodulePath,
        depth: node.depth + 1,
        state: 'loading',
        message: loadingMessage
      })
      continue
    }
    if (state.status === 'error') {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-error::${node.area}::${submodulePath}`,
        submodulePath,
        depth: node.depth + 1,
        state: 'error',
        message: state.error
      })
      continue
    }
    if (state.entries.length === 0) {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-empty::${node.area}::${submodulePath}`,
        submodulePath,
        depth: node.depth + 1,
        state: 'empty',
        message: emptyMessage
      })
      continue
    }
    const filteredInnerEntries = fileFilter?.isActive
      ? state.entries.filter((innerEntry) =>
          matchesSourceControlFileFilter(`${submodulePath}/${innerEntry.path}`, fileFilter)
        )
      : state.entries
    const childTree =
      filteredInnerEntries === state.entries
        ? getCachedSubmoduleChildNodes(node, state.entries)
        : buildSubmoduleChildNodes(node, filteredInnerEntries)
    for (const row of flattenSourceControlTree(childTree, collapsedDirectoryKeys)) {
      result.push(row)
    }
    if (state.didHitLimit) {
      result.push({
        type: 'submodule-placeholder',
        key: `submodule-truncated::${node.area}::${submodulePath}`,
        submodulePath,
        depth: node.depth + 1,
        state: 'truncated'
      })
    }
  }
  return result
}
