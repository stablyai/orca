import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  collectAmbiguousTerminalTabIds,
  getLiveFolderWorkspaceIds,
  getMobileSessionWorktreeIds,
  graphState,
  jsonContentEquals,
  mobilePublicationEpoch
} from './graph-state'
import { buildMobileSessionWorktreeInputs } from './mobile-session-inputs'
import { mobileSessionPublicationInputs } from './mobile-session-publication-inputs'
import {
  isMobilePublishableBrowserWorkspace,
  isMobilePublishableOpenFile,
  isWebOnlyMirroredTerminalTab
} from './mobile-session-surfaces'
import {
  appendFallbackEditorTabsToGroups,
  buildMobileSessionGroupProjection,
  pruneTabGroupLayout
} from './mobile-session-group-projection'
import { disambiguatePlainShellTabTitles } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { buildMobileTerminalSurfaceTabs } from './mobile-session-terminal-tabs'
import { buildMobileMarkdownTab, buildMobileFileTab } from './mobile-session-editor-tabs'
import { buildMobileBrowserTab } from './mobile-session-browser-tabs'
import { buildBrowserPageInventory } from './browser-page-inventory'
import {
  canReuseBrowserPageInventory,
  canReuseMobileSessionSnapshot
} from './mobile-session-capture'
import {
  collectDirtyMobileSessionWorkspacesWithScanHint,
  mobileSessionWorkspaceSourcesUnchanged,
  readMobileSessionWorkspaceSources
} from './mobile-session-dirty-workspaces'
import { hostSessionTabMappingRevision } from '../web-session-tabs-sync/state'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { mainListsWorkspaceTerminals } from './main-owned-terminal-list'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

export function buildMobileSessionTabSnapshots(
  state: AppState,
  systemPrefersDark = getSystemPrefersDark(),
  ambiguousTerminalTabIds: ReadonlySet<string> = collectAmbiguousTerminalTabIds(
    state.tabsByWorktree
  )
): RuntimeMobileSessionTabsSnapshot[] {
  const publicationInputs = mobileSessionPublicationInputs(state, systemPrefersDark)
  const { browserTabsByWorktree } = publicationInputs
  const { openFileIndexes } = publicationInputs
  const liveFolderWorkspaceIds = getLiveFolderWorkspaceIds(state)
  const previousWorktreeIds = graphState.cachedMobileSessionWorktreeIds?.ids ?? null
  const worktreeIds = getMobileSessionWorktreeIds(state, browserTabsByWorktree)
  const snapshots: RuntimeMobileSessionTabsSnapshot[] = []
  const sources = { state, publication: publicationInputs, ambiguousTerminalTabIds }
  const { dirty: dirtyWorkspaces, workspaceKeyedSourcesNeedScan } =
    collectDirtyMobileSessionWorkspacesWithScanHint(
      graphState.mobileSessionPublicationSources,
      sources
    )

  for (const worktreeId of worktreeIds) {
    // Switch point: main writes the rows of the workspaces it owns; this window reports its view.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && mainListsWorkspaceTerminals(state, worktreeId)) {
      graphState.mobileSessionSnapshotCacheByWorktree.delete(worktreeId)
      continue
    }
    if (worktreeId.startsWith('folder:')) {
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder' && !liveFolderWorkspaceIds.has(scope.folderWorkspaceId)) {
        graphState.mobileSessionSnapshotCacheByWorktree.delete(worktreeId)
        continue
      }
    }
    const cached = graphState.mobileSessionSnapshotCacheByWorktree.get(worktreeId)
    if (
      cached &&
      dirtyWorkspaces !== 'all' &&
      !dirtyWorkspaces.has(worktreeId) &&
      cached.inputs.mountedSurfaceCaptureByTabId.size === 0 &&
      (!workspaceKeyedSourcesNeedScan
        ? cached.mappingRevision === hostSessionTabMappingRevision(worktreeId)
        : mobileSessionWorkspaceSourcesUnchanged(
            cached.sources,
            state,
            worktreeId,
            publicationInputs,
            openFileIndexes.crossPlacedWorkspaces
          ))
    ) {
      snapshots.push(cached.snapshot)
      continue
    }
    const worktreeSources = readMobileSessionWorkspaceSources(
      state,
      worktreeId,
      publicationInputs,
      openFileIndexes.crossPlacedWorkspaces
    )
    const mappingRevision = hostSessionTabMappingRevision(worktreeId)
    const inputs = buildMobileSessionWorktreeInputs(
      state,
      worktreeId,
      publicationInputs,
      ambiguousTerminalTabIds
    )
    if (cached && canReuseMobileSessionSnapshot(cached.inputs, inputs)) {
      cached.sources = worktreeSources
      cached.mappingRevision = mappingRevision
      snapshots.push(cached.snapshot)
      continue
    }
    const terminalTabById = new Map(inputs.terminalTabs.map((tab) => [tab.id, tab]))
    const browserWorkspaceById = new Map(
      inputs.browserWorkspaces.map((workspace) => [workspace.id, workspace])
    )
    const unifiedTabById = new Map(inputs.unifiedTabs.map((tab) => [tab.id, tab]))
    const openFilesForWorktree = inputs.openFilesById
    const editorIds = inputs.openFileIds.filter((fileId) => {
      const file = openFilesForWorktree?.get(fileId)
      return file ? isMobilePublishableOpenFile(file) : false
    })
    const terminalIds = [...terminalTabById.values()]
      .filter(
        (terminal) =>
          !isWebOnlyMirroredTerminalTab(terminal, inputs.terminalLayoutByTabId.get(terminal.id))
      )
      .map((terminal) => terminal.id)
    const groupProjection = buildMobileSessionGroupProjection(inputs, {
      terminalIds,
      editorIds,
      browserIds: [...browserWorkspaceById.values()]
        .filter(isMobilePublishableBrowserWorkspace)
        .map((workspace) => workspace.id)
    })
    const disambiguatedTerminals = disambiguatePlainShellTabTitles(
      [...terminalTabById.values()],
      inputs.generatedTitlesEnabled
    )
    const tabs: RuntimeMobileSessionSnapshotTab[] = []
    const emittedEditorFileIds = new Set<string>()
    const emittedEditorTabIds = new Set<string>()

    for (const item of groupProjection.order) {
      if (item.type === 'terminal') {
        const terminal = terminalTabById.get(item.id)
        if (
          !terminal ||
          isWebOnlyMirroredTerminalTab(terminal, inputs.terminalLayoutByTabId.get(terminal.id))
        ) {
          continue
        }
        tabs.push(
          ...buildMobileTerminalSurfaceTabs(
            inputs,
            terminal,
            item.tabId,
            disambiguatedTerminals.get(terminal.id)
          )
        )
      } else if (item.type === 'editor') {
        const file = openFilesForWorktree?.get(item.id)
        if (!file || !isMobilePublishableOpenFile(file)) {
          continue
        }
        const unifiedTab = item.tabId ? unifiedTabById.get(item.tabId) : undefined
        tabs.push(
          buildMobileMarkdownTab(inputs, file, unifiedTab) ??
            buildMobileFileTab(inputs, file, unifiedTab)
        )
        emittedEditorFileIds.add(file.id)
        emittedEditorTabIds.add(item.tabId ?? item.id)
      } else if (item.type === 'browser') {
        const workspace = browserWorkspaceById.get(item.id)
        if (!workspace || !isMobilePublishableBrowserWorkspace(workspace)) {
          continue
        }
        tabs.push(
          buildMobileBrowserTab(
            inputs,
            workspace,
            item.tabId ? unifiedTabById.get(item.tabId) : undefined
          )
        )
      }
    }

    const fallbackEditorTabs: { tabId: string; groupId: string | null }[] = []
    if (openFilesForWorktree) {
      const unifiedEditorTabs = inputs.unifiedTabs.filter(
        (tab) => tab.contentType === 'editor' || tab.contentType === 'diff'
      )
      const unifiedEditorFileIds = new Set(unifiedEditorTabs.map((tab) => tab.entityId))
      for (const unifiedTab of unifiedEditorTabs) {
        if (emittedEditorTabIds.has(unifiedTab.id)) {
          continue
        }
        const file = openFilesForWorktree.get(unifiedTab.entityId)
        if (!file || !isMobilePublishableOpenFile(file)) {
          continue
        }
        const fallbackTab =
          buildMobileMarkdownTab(inputs, file, unifiedTab) ??
          buildMobileFileTab(inputs, file, unifiedTab)
        tabs.push(fallbackTab)
        fallbackEditorTabs.push({ tabId: fallbackTab.id, groupId: unifiedTab.groupId })
        emittedEditorTabIds.add(unifiedTab.id)
      }
      // Switch point: a row goes out under its tab id only, the id main's layout resolves (L280).
      const tablessFiles = ORCA_LAYOUT_OWNER_IS_MAIN ? [] : openFilesForWorktree.values()
      for (const file of tablessFiles) {
        if (!isMobilePublishableOpenFile(file) || emittedEditorFileIds.has(file.id)) {
          continue
        }
        if (unifiedEditorFileIds.has(file.id)) {
          emittedEditorFileIds.add(file.id)
          continue
        }
        const fallbackTab = buildMobileMarkdownTab(inputs, file) ?? buildMobileFileTab(inputs, file)
        tabs.push(fallbackTab)
        fallbackEditorTabs.push({ tabId: fallbackTab.id, groupId: null })
        emittedEditorFileIds.add(file.id)
      }
    }

    const active = tabs.find((tab) => tab.isActive) ?? null
    const tabGroups = appendFallbackEditorTabsToGroups(
      groupProjection.tabGroups,
      inputs.groups,
      inputs.activeGroupId,
      fallbackEditorTabs,
      active?.id ?? null
    )
    const tabGroupLayout =
      tabGroups && tabGroups.length > 0
        ? pruneTabGroupLayout(inputs.tabGroupLayout, new Set(tabGroups.map((group) => group.id)))
        : groupProjection.tabGroupLayout
    const hasCrossPlacedTabs = openFileIndexes.crossPlacedWorkspaces.has(worktreeId)
    const content = {
      activeGroupId:
        hasCrossPlacedTabs && !tabGroups?.some((group) => group.id === inputs.activeGroupId)
          ? null
          : inputs.activeGroupId,
      activeTabId: active?.id ?? null,
      activeTabType: active?.type ?? null,
      ...(tabGroups && tabGroups.length > 0 ? { tabGroups } : {}),
      ...(tabGroupLayout ? { tabGroupLayout } : {}),
      // Same array object: equality checks and the wire base stop at identity, not at N rows.
      browserPageInventory:
        cached?.content.browserPageInventory && canReuseBrowserPageInventory(cached.inputs, inputs)
          ? cached.content.browserPageInventory
          : buildBrowserPageInventory(inputs),
      tabs
    }
    const candidateVersion = ++graphState.mobileSessionSnapshotVersion
    if (cached && jsonContentEquals(cached.content, content)) {
      const snapshot =
        cached.snapshot.worktreeInstanceId === inputs.worktreeInstanceId
          ? cached.snapshot
          : {
              worktree: worktreeId,
              ...(inputs.worktreeInstanceId
                ? { worktreeInstanceId: inputs.worktreeInstanceId }
                : {}),
              publicationEpoch: mobilePublicationEpoch,
              snapshotVersion: candidateVersion,
              ...content
            }
      graphState.mobileSessionSnapshotCacheByWorktree.set(worktreeId, {
        sources: worktreeSources,
        mappingRevision,
        inputs,
        content,
        snapshot
      })
      snapshots.push(snapshot)
      continue
    }
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: worktreeId,
      ...(inputs.worktreeInstanceId ? { worktreeInstanceId: inputs.worktreeInstanceId } : {}),
      publicationEpoch: mobilePublicationEpoch,
      snapshotVersion: candidateVersion,
      ...content
    }
    const cacheEntry = { sources: worktreeSources, mappingRevision, inputs, content, snapshot }
    graphState.mobileSessionSnapshotCacheByWorktree.set(worktreeId, cacheEntry)
    snapshots.push(snapshot)
  }
  if (
    previousWorktreeIds !== worktreeIds ||
    graphState.mobileSessionSnapshotCacheByWorktree.size > worktreeIds.size
  ) {
    for (const worktreeId of graphState.mobileSessionSnapshotCacheByWorktree.keys()) {
      if (!worktreeIds.has(worktreeId)) {
        graphState.mobileSessionSnapshotCacheByWorktree.delete(worktreeId)
      }
    }
  }
  // Recorded last: a build that throws midway leaves the next one comparing against older sources.
  graphState.mobileSessionPublicationSources = sources
  return snapshots
}
