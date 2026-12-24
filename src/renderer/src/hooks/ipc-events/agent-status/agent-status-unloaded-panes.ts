import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import {
  resolveAgentPaneAuthorityKey,
  sourceTabIdsForAgentPaneAuthorityOwnerTabs
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../store/types'
import type { UnloadedAgentStatusRecord } from './agent-status-bridge-types'
import {
  resolveWorktreeConnectionFromRoutingIndex,
  type AgentStatusWorktreeCatalogIndex
} from './agent-status-pane-routing-index'

const leafIdsByRoot = new WeakMap<TerminalPaneLayoutNode, Set<string>>()

export const paneKeyTabId = (paneKey: string, fallback?: string): string | null =>
  parsePaneKey(paneKey)?.tabId ?? parseLegacyNumericPaneKey(paneKey)?.tabId ?? (fallback || null)

export function mergeUnloadedRecord(
  prev: UnloadedAgentStatusRecord | undefined,
  next: UnloadedAgentStatusRecord
): UnloadedAgentStatusRecord {
  return {
    announce: Boolean(prev?.announce || next.announce),
    authorityRestartId: prev?.authorityRestartId ?? next.authorityRestartId,
    runtimeWorktreeId: next.runtimeWorktreeId ?? prev?.runtimeWorktreeId
  }
}

function isPaneTabReady(
  state: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  paneKey: string
): string | null {
  const parsed = parsePaneKey(resolveAgentPaneAuthorityKey(paneKey))
  if (!parsed || !getTerminalTabOwnerWorktreeId(state.tabsByWorktree, parsed.tabId)) {
    return null
  }
  const root = state.terminalLayoutsByTabId?.[parsed.tabId]?.root
  if (!root) {
    return parsed.tabId
  }
  let leaves = leafIdsByRoot.get(root)
  if (!leaves) {
    leaves = new Set(collectLayoutLeafIdsInOrder(root))
    leafIdsByRoot.set(root, leaves)
  }
  return leaves.has(parsed.leafId) ? parsed.tabId : null
}

export function collectDueUnloadedTabsForStoreUpdate(
  unloaded: ReadonlyMap<string, ReadonlyMap<string, UnloadedAgentStatusRecord>>,
  state: AppState,
  previous: AppState
): Set<string> {
  const due = new Set<string>()
  if (unloaded.size === 0) {
    return due
  }
  const tabDiff =
    state.tabsByWorktree !== previous.tabsByWorktree
      ? readTabMapChanges(state.tabsByWorktree, previous.tabsByWorktree)
      : null
  const layoutDiff =
    tabDiff?.kind !== 'full-resync' &&
    state.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId
      ? readRecordChanges(state.terminalLayoutsByTabId, previous.terminalLayoutsByTabId)
      : null
  const fullCheck = tabDiff?.kind === 'full-resync' || layoutDiff?.kind === 'full-resync'
  const candidateTabs = new Set<string>()
  if (!fullCheck) {
    if (tabDiff?.kind === 'addressed') {
      tabDiff.tabIds.forEach((id) => candidateTabs.add(id))
    }
    if (layoutDiff?.kind === 'addressed') {
      layoutDiff.keys.forEach((id) => candidateTabs.add(id))
    }
    if (candidateTabs.size > 0) {
      sourceTabIdsForAgentPaneAuthorityOwnerTabs(candidateTabs).forEach((id) =>
        candidateTabs.add(id)
      )
    }
  }
  for (const tabId of fullCheck ? unloaded.keys() : candidateTabs) {
    for (const paneKey of unloaded.get(tabId)?.keys() ?? []) {
      const resolvedTab = isPaneTabReady(state, paneKey)
      if (resolvedTab) {
        due.add(tabId)
        due.add(resolvedTab)
      }
    }
  }
  const catalogChanged =
    fullCheck ||
    selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
    state.projectGroups !== previous.projectGroups ||
    selectWorktreesByRepo(state) !== selectWorktreesByRepo(previous) ||
    state.repos !== previous.repos
  if (catalogChanged) {
    let catalog: AgentStatusWorktreeCatalogIndex | null = null
    for (const [tabId, panes] of unloaded) {
      for (const [paneKey, record] of panes) {
        if (!record.runtimeWorktreeId) {
          continue
        }
        catalog ??= {
          worktreesById: getIndexedWorktreeMap(selectWorktreesByRepo(state)),
          reposById: getIndexedRepoMap(state.repos),
          folderCatalog: {
            folderWorkspaces: selectFolderWorkspaces(state),
            projectGroups: state.projectGroups,
            repos: state.repos
          }
        }
        if (
          resolveWorktreeConnectionFromRoutingIndex(catalog, record.runtimeWorktreeId)
            .worktreeExists
        ) {
          due.add(tabId)
          const resolvedTab = paneKeyTabId(resolveAgentPaneAuthorityKey(paneKey))
          if (resolvedTab) {
            due.add(resolvedTab)
          }
        }
      }
    }
  }
  return due
}

export function createUnloadedAgentPanes() {
  const unloaded = new Map<string, Map<string, UnloadedAgentStatusRecord>>()
  return {
    get size(): number {
      return unloaded.size
    },
    note(data: AgentStatusIpcPayload, record: UnloadedAgentStatusRecord): void {
      const tabId = paneKeyTabId(data.paneKey, data.tabId)
      if (!tabId) {
        return
      }
      let panes = unloaded.get(tabId)
      if (!panes) {
        unloaded.set(tabId, (panes = new Map()))
      }
      panes.set(data.paneKey, mergeUnloadedRecord(panes.get(data.paneKey), record))
    },
    forget(paneKey: string): void {
      const resolved = resolveAgentPaneAuthorityKey(paneKey)
      const tabIds = new Set<string>()
      const firstTab = paneKeyTabId(paneKey)
      const resolvedTab = paneKeyTabId(resolved)
      if (firstTab) {
        tabIds.add(firstTab)
      }
      if (resolvedTab) {
        tabIds.add(resolvedTab)
        sourceTabIdsForAgentPaneAuthorityOwnerTabs(new Set([resolvedTab])).forEach((id) =>
          tabIds.add(id)
        )
      }
      for (const tabId of tabIds) {
        const panes = unloaded.get(tabId)
        if (!panes) {
          continue
        }
        for (const candidate of panes.keys()) {
          if (candidate === paneKey || resolveAgentPaneAuthorityKey(candidate) === resolved) {
            panes.delete(candidate)
          }
        }
        if (panes.size === 0) {
          unloaded.delete(tabId)
        }
      }
    },
    takeForRead(
      askedTabs: readonly string[] | null,
      wasChanged: (paneKey: string) => boolean,
      onChangedPane: (paneKey: string) => void,
      keepKeys: ReadonlySet<string> | null
    ): Map<string, UnloadedAgentStatusRecord> {
      const takenByResolved = new Map<string, UnloadedAgentStatusRecord>()
      for (const tabId of askedTabs ?? [...unloaded.keys()]) {
        const panes = unloaded.get(tabId)
        if (!panes) {
          continue
        }
        for (const [paneKey, record] of panes) {
          const resolved = resolveAgentPaneAuthorityKey(paneKey)
          if (wasChanged(paneKey)) {
            onChangedPane(paneKey)
            continue
          }
          if (keepKeys?.has(paneKey) || keepKeys?.has(resolved)) {
            continue
          }
          panes.delete(paneKey)
          takenByResolved.set(resolved, mergeUnloadedRecord(takenByResolved.get(resolved), record))
        }
        if (panes.size === 0) {
          unloaded.delete(tabId)
        }
      }
      return takenByResolved
    },
    collectDueTabs(state: AppState, previous: AppState): Set<string> {
      return collectDueUnloadedTabsForStoreUpdate(unloaded, state, previous)
    },
    clear(): void {
      unloaded.clear()
    }
  }
}
