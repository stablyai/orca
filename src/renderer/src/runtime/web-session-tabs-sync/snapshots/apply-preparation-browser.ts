import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { browserInitializationReceiptStale } from '../tab-projection/browser-initialization-presentation'
import { buildWebSessionExistingTabIndex } from '../placement/web-session-existing-tab-index'
import { resolveWebSessionVisibleTabId } from '../navigation/web-session-focus-intent'
import { chooseTargetGroupId, buildHostGroupIdByTabId } from '../placement/tab-group-layout-tree'
import {
  buildMirroredBrowserTabs,
  browserWorkspaceHasRemoteEnvironmentPage,
  browserWorkspaceHasClientHostedEnvironmentPage
} from '../tab-projection/mirrored-browser-tabs'
import { browserWorkspaceOwnedByRemovedEnvironment } from '../tab-projection/removed-environment-browser-retirement'
import { findMergedMirroredBrowserEntry } from '../tab-projection/mirrored-browser-tab-dedupe'
import type { MirroredBrowserTab } from '../state'
import { buildMirroredEditorTabs } from '../tab-projection/tab-builders'
import {
  buildMirroredAgentTabs,
  isReadyBrowserTab,
  isReadyEditorTab
} from '../tab-projection/terminal-surfaces'
import {
  hostSnapshotAffirmsAgentSessions,
  hostSnapshotAffirmsClientHostedPages,
  hostSnapshotAffirmsWorktreeContents
} from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { prepareWebSessionTabsSnapshotBase } from './apply-preparation-base'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { holdsUnsavedEdit } from '../../../store/slices/editor/hydration/moved-project-edits'
import {
  advanceWebSessionOpenFilesIndex,
  sameOpenFiles,
  webSessionOpenFilesForWorktree
} from './state-equality-files'
import { shouldRetainStructuredAgentSessionLaunchTab } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { executionHostIdForSessionTabsOwner } from '../../native-chat/local-sessions/local-structured-session-owner'
import { isAgentSessionTabOfAnotherHost } from '../identity/mirror-row-ownership'
import { isUnlistedCreatedChat } from '@/lib/agent-session/launch/pane/structured-agent-session-unlisted-created-chats'
import { prepareAgentTabSnapshot } from './agent-tab-snapshot'

export function prepareWebSessionTabsSnapshotBrowser(
  base: ReturnType<typeof prepareWebSessionTabsSnapshotBase>
) {
  const {
    state,
    snapshot,
    environmentId,
    worktreeId,
    now,
    mirroredTerminalTabEntries,
    mirroredTerminalIds,
    removedTerminalIds,
    reconcilesNonAgentTabs,
    batchContext,
    navigationIntentTab
  } = base
  const targetGroupId = chooseTargetGroupId(state, snapshot)
  const hostGroupIdByTabId = buildHostGroupIdByTabId(snapshot.tabGroups)
  const currentUnifiedTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const snapshotExecutionHostId = executionHostIdForSessionTabsOwner(environmentId)
  const {
    mayAdoptInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    framePublishesDirectChat,
    publishedAgentSessionIds,
    claimedAgentSessionIds,
    projection
  } = prepareAgentTabSnapshot({
    state,
    snapshot,
    environmentId,
    executionHostId: snapshotExecutionHostId,
    currentTabs: currentUnifiedTabs,
    hostGroupIdByTabId,
    requestReceivedFrame: base.options?.requestReceivedFrame
  })
  const agentSessionsAffirmed = hostSnapshotAffirmsAgentSessions(snapshot)
  const existingTabIndex = buildWebSessionExistingTabIndex({ unifiedTabs: currentUnifiedTabs })
  const reconcilesBrowserTabs =
    reconcilesNonAgentTabs && !browserInitializationReceiptStale(snapshot)
  const readyBrowserTabs = reconcilesBrowserTabs ? snapshot.tabs.filter(isReadyBrowserTab) : []
  const nextRemoteBrowserPageIds = new Set(readyBrowserTabs.map((tab) => tab.browserPageId))
  const mirroredBrowserTabs = reconcilesBrowserTabs
    ? buildMirroredBrowserTabs(
        snapshot,
        environmentId,
        state,
        hostGroupIdByTabId,
        targetGroupId,
        mirroredTerminalTabEntries.length,
        now,
        base.options?.reconcileBrowserPage
      )
    : []
  const mirroredBrowserWorkspaceIds = new Set(
    mirroredBrowserTabs.map((entry) => entry.workspace.id)
  )
  const mirroredEntryByPageId = new Map<string, MirroredBrowserTab>()
  for (const entry of mirroredBrowserTabs) {
    mirroredEntryByPageId.set(entry.page.id, entry)
    mirroredEntryByPageId.set(entry.remotePageId, entry)
  }
  const currentBrowserTabs = state.browserTabsByWorktree[worktreeId] ?? []
  const mergedBrowserWorkspaceToMirrored = new Map<string, MirroredBrowserTab>()
  if (reconcilesBrowserTabs && mirroredEntryByPageId.size > 0) {
    for (const workspace of currentBrowserTabs) {
      if (mirroredBrowserWorkspaceIds.has(workspace.id)) {
        continue
      }
      const matched = findMergedMirroredBrowserEntry(
        state,
        workspace,
        environmentId,
        mirroredEntryByPageId
      )
      if (matched) {
        mergedBrowserWorkspaceToMirrored.set(workspace.id, matched)
      }
    }
  }
  const removedBrowserWorkspaceIds = new Set(
    (reconcilesBrowserTabs ? currentBrowserTabs : [])
      .filter((tab) => {
        if (
          mirroredBrowserWorkspaceIds.has(tab.id) ||
          mergedBrowserWorkspaceToMirrored.has(tab.id) ||
          browserWorkspaceOwnedByRemovedEnvironment(state, tab, environmentId)
        ) {
          return true
        }
        if (
          !browserWorkspaceHasRemoteEnvironmentPage(state, tab, environmentId) ||
          // Desktop guests survive runtime restart. Hold client-hosted rows until worktree publication or the bounded unreconciled flag clears; unpublished empty frames prove no close.
          (!hostSnapshotAffirmsClientHostedPages(snapshot) &&
            browserWorkspaceHasClientHostedEnvironmentPage(state, tab, environmentId))
        ) {
          return false
        }
        // Staged/restored handles predate host proof; absence cannot cull optimistic creates or recovering pages before publication.
        if (
          (state.browserPagesByWorkspace[tab.id] ?? []).some((page) => {
            const handle = state.remoteBrowserPageHandlesByPageId[page.id]
            return handle?.staged === true || handle?.restoredFromSession === true
          })
        ) {
          return false
        }
        return !(state.browserPagesByWorkspace[tab.id] ?? []).some((page) => {
          const handle = state.remoteBrowserPageHandlesByPageId[page.id]
          return (
            handle?.environmentId === environmentId &&
            nextRemoteBrowserPageIds.has(handle.remotePageId)
          )
        })
      })
      .map((tab) => tab.id)
  )
  const retainedBrowserTabs = currentBrowserTabs.filter(
    (tab) => !removedBrowserWorkspaceIds.has(tab.id)
  )
  const nextBrowserTabs =
    retainedBrowserTabs.length + mirroredBrowserTabs.length > 0
      ? [...retainedBrowserTabs, ...mirroredBrowserTabs.map((entry) => entry.workspace)]
      : null
  const readyEditorTabs = reconcilesNonAgentTabs ? snapshot.tabs.filter(isReadyEditorTab) : []
  const worktreeOpenFiles = webSessionOpenFilesForWorktree(state, worktreeId, batchContext)
  const mirroredEditorTabs = buildMirroredEditorTabs(
    snapshot,
    environmentId,
    state.openFiles,
    existingTabIndex,
    hostGroupIdByTabId,
    targetGroupId,
    mirroredTerminalTabEntries.length + mirroredBrowserTabs.length,
    now,
    (fileId) => state.editorDrafts?.[fileId] !== undefined,
    navigationIntentTab?.id ?? resolveWebSessionVisibleTabId(state, worktreeId)
  )
  const mirroredAgentTabs = buildMirroredAgentTabs(
    snapshot,
    snapshotExecutionHostId,
    hostGroupIdByTabId,
    targetGroupId,
    mirroredTerminalTabEntries.length + mirroredBrowserTabs.length + mirroredEditorTabs.length,
    currentUnifiedTabs,
    now,
    projection
  )
  if (directlyOpened) {
    mirroredAgentTabs.push(...directlyOpened.values())
  }
  const mirroredEditorFileIds = new Set(mirroredEditorTabs.map((entry) => entry.file.id))
  const mirroredEditorHostTabIds = new Set(mirroredEditorTabs.map((entry) => entry.hostTabId))
  const mirroredOpenFiles = [
    ...new Map(mirroredEditorTabs.map((entry) => [entry.file.id, entry.file])).values()
  ]
  const mirroredFileRecords = new Set(mirroredOpenFiles)
  // A host that has not published this worktree yet proves nothing about its editor tabs.
  const reconcilesEditorFiles =
    reconcilesNonAgentTabs && hostSnapshotAffirmsWorktreeContents(snapshot)
  // Only host-mirrored files; locally opened tabs have no host counterpart to list them.
  const unlistedEditorFiles = (reconcilesEditorFiles ? worktreeOpenFiles : []).filter(
    (file) =>
      file.runtimeEnvironmentId === environmentId &&
      (file.mode === 'edit' || file.mode === 'markdown-preview' || file.mode === 'diff') &&
      file.mirroredFromRuntimeSession === true &&
      !mirroredEditorFileIds.has(file.id)
  )
  // The host's close must not drop text typed here: the tab stays as this client's own.
  const releasedEditorFiles = new Set(
    unlistedEditorFiles.filter((file) => holdsUnsavedEdit(file, state.editorDrafts))
  )
  const removedEditorFileIds = new Set(
    unlistedEditorFiles.filter((file) => !releasedEditorFiles.has(file)).map((file) => file.id)
  )
  const isReplacedOpenFile = (file: OpenFile): boolean =>
    mirroredFileRecords.has(file) ||
    (file.runtimeEnvironmentId === environmentId &&
      (removedEditorFileIds.has(file.id) || mirroredEditorFileIds.has(file.id)))
  const replacedOpenFileCount = worktreeOpenFiles.filter(isReplacedOpenFile).length
  // Both consumers are worktree-scoped; use surviving IDs without walking global files.
  const nextWorktreeOpenFileIds = new Set<string>([
    ...worktreeOpenFiles.filter((file) => !isReplacedOpenFile(file)).map((file) => file.id),
    ...mirroredEditorFileIds
  ])
  const nextOpenFiles = (() => {
    // No drops, releases or mirrors means identical output; skip the global rebuild equality would discard.
    if (
      replacedOpenFileCount === 0 &&
      mirroredOpenFiles.length === 0 &&
      releasedEditorFiles.size === 0
    ) {
      return state.openFiles
    }
    const retained = state.openFiles
      .filter((file) => !(file.worktreeId === worktreeId && isReplacedOpenFile(file)))
      .map((file) =>
        releasedEditorFiles.has(file) ? { ...file, mirroredFromRuntimeSession: undefined } : file
      )
    const next = [...retained, ...mirroredOpenFiles]
    return sameOpenFiles(state.openFiles, next) ? state.openFiles : next
  })()
  advanceWebSessionOpenFilesIndex(batchContext, nextOpenFiles, worktreeId)
  // A host rename keeps its tab id for the new path; unsaved text of the old path moves to its own id.
  const displacedEditorTabIds = new Map<string, string>()
  for (const tab of currentUnifiedTabs) {
    if (
      (tab.contentType === 'editor' || tab.contentType === 'diff') &&
      mirroredEditorHostTabIds.has(tab.id) &&
      !mirroredEditorFileIds.has(tab.entityId) &&
      worktreeOpenFiles.some(
        (file) => file.id === tab.entityId && holdsUnsavedEdit(file, state.editorDrafts)
      )
    ) {
      displacedEditorTabIds.set(tab.id, createNonSecureContextUuid())
    }
  }
  const releasedEditorFileIds = new Set([...releasedEditorFiles].map((file) => file.id))
  const rekeyedUnifiedTabs =
    displacedEditorTabIds.size === 0 && releasedEditorFileIds.size === 0
      ? currentUnifiedTabs
      : currentUnifiedTabs.map((tab) => {
          const id = displacedEditorTabIds.get(tab.id)
          if (!id && !releasedEditorFileIds.has(tab.entityId)) {
            return tab
          }
          return { ...tab, id: id ?? tab.id, serverEntityId: undefined }
        })
  const retainedUnifiedTabs = rekeyedUnifiedTabs.filter((tab) => {
    if (tab.contentType === 'agent-session') {
      if (
        !claimedAgentSessionIds.has(tab.entityId) &&
        isAgentSessionTabOfAnotherHost(state, tab, snapshotExecutionHostId)
      ) {
        return true
      }
      // Matching host identity replaces provisional tabs immediately or both panes render before lifecycle publication.
      return (
        !publishedAgentSessionIds.has(tab.entityId) &&
        (!agentSessionsAffirmed ||
          shouldRetainStructuredAgentSessionLaunchTab(worktreeId, tab.entityId) ||
          isUnlistedCreatedChat(worktreeId, tab.entityId))
      )
    }
    if (tab.contentType === 'browser') {
      return (
        !removedBrowserWorkspaceIds.has(tab.entityId) &&
        !mirroredBrowserWorkspaceIds.has(tab.entityId)
      )
    }
    if (tab.contentType === 'editor' || tab.contentType === 'diff') {
      return (
        !removedEditorFileIds.has(tab.entityId) &&
        !mirroredEditorFileIds.has(tab.entityId) &&
        !mirroredEditorHostTabIds.has(tab.id)
      )
    }
    if (tab.contentType !== 'terminal') {
      return true
    }
    if (removedTerminalIds.has(tab.entityId) || removedTerminalIds.has(tab.id)) {
      return false
    }
    return !mirroredTerminalIds.has(tab.entityId) && !mirroredTerminalIds.has(tab.id)
  })
  const existingViewModeByTabId = new Map(
    currentUnifiedTabs
      .filter((tab) => tab.contentType === 'terminal' && tab.viewMode)
      .map((tab) => [tab.id, tab.viewMode] as const)
  )
  return {
    ...base,
    targetGroupId,
    mayAdoptInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    framePublishesDirectChat,
    hostGroupIdByTabId,
    currentUnifiedTabs: rekeyedUnifiedTabs,
    displacedEditorTabIds,
    existingTabIndex:
      displacedEditorTabIds.size === 0
        ? existingTabIndex
        : buildWebSessionExistingTabIndex({ unifiedTabs: rekeyedUnifiedTabs }),
    readyBrowserTabs,
    nextRemoteBrowserPageIds,
    mirroredBrowserTabs,
    mirroredBrowserWorkspaceIds,
    mergedBrowserWorkspaceToMirrored,
    currentBrowserTabs,
    removedBrowserWorkspaceIds,
    retainedBrowserTabs,
    nextBrowserTabs,
    readyEditorTabs,
    worktreeOpenFiles,
    mirroredEditorTabs,
    mirroredAgentTabs,
    mirroredEditorFileIds,
    mirroredEditorHostTabIds,
    removedEditorFileIds,
    nextWorktreeOpenFileIds,
    nextOpenFiles,
    retainedUnifiedTabs,
    existingViewModeByTabId
  }
}
