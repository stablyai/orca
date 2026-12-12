import type { ActiveWorktreeStateTransition } from '../../worktrees/session/worktree-selection-contract'
import type { TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { AppState } from '../../../types'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { sanitizeRecentTabIds } from '../../tabs/tab-selection-history'
import {
  nextActiveIdAfterRemoval,
  removeEmptyEditorGroups,
  removeTabIdsFromGroup,
  rekeyFileIdRecord
} from '../file-ids/open-file-path-rekey'
import { rekeyEditorBuffers, writeEditorBuffer } from '../buffers/editor-buffer-record'
import type {
  RestoredEditorOwnerMigration,
  RestoredEditorOwnerResult
} from '../types/restored-editor-owner'
import { resolveRestoredEditorOwnerDestination } from './restored-editor-owner-destination'
import { rekeyRestoredEditorTabsInPlace } from './restored-editor-owner-in-place'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'

/** The group a moved restored tab joins: the workspace's active one, else its first, else a new one. */
export function restoredEditorTargetGroupId(
  s: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  return (
    s.activeGroupIdByWorktree[worktreeId] ??
    s.groupsByWorktree[worktreeId]?.[0]?.id ??
    createBrowserUuid()
  )
}

export function buildRestoredEditorOwnerTransition(
  args: RestoredEditorOwnerMigration,
  assignResult: (result: RestoredEditorOwnerResult) => void,
  /** The group main was asked to append to (layout-owner build). */
  proposedTargetGroupId?: string
): ActiveWorktreeStateTransition {
  return (s) => {
    const destination = resolveRestoredEditorOwnerDestination(s, args)
    if (!destination.ok) {
      assignResult({ ok: false, reason: destination.reason })
      return destination.reason === 'stale'
        ? { patch: {}, activate: false }
        : { patch: destination.patch, activate: false }
    }
    const { source, newFileId, previewIdMigrations, operationProvenance } = destination
    // The pause covered every view of the shared record; views staying behind must save again too.
    const settled = ORCA_LAYOUT_OWNER_IS_MAIN
      ? writeEditorBuffer(s, source.id, { pendingOwnerMigration: undefined })
      : null
    const baseOpenFiles = settled ? settled.openFiles : s.openFiles
    const parsedHost = parseExecutionHostId(args.targetExecutionHostId)
    const externalSshTargetId =
      parsedHost?.kind === 'ssh' && args.targetRuntimeEnvironmentId === null
        ? parsedHost.targetId
        : undefined
    const migrations = new Map([[source.id, newFileId], ...previewIdMigrations])
    const movedFileIds = new Set(migrations.keys())
    const sourceWorktreeId = source.worktreeId
    const targetWorktreeId = args.targetWorktreeId
    const movedTabs = (s.unifiedTabsByWorktree[sourceWorktreeId] ?? []).filter((tab) =>
      movedFileIds.has(tab.entityId)
    )
    const movedTabIds = new Set(movedTabs.map((tab) => tab.id))
    const tabIdMigration = new Map(
      movedTabs.map((tab) => [tab.id, migrations.get(tab.id) ?? tab.id])
    )
    const mappedMovedTabIds = movedTabs.map((tab) => tabIdMigration.get(tab.id) ?? tab.id)
    const mappedMovedTabIdSet = new Set(mappedMovedTabIds)
    const mappedMovedTabBarIds = movedTabs.map(
      (tab) => migrations.get(tab.entityId) ?? tab.entityId
    )
    const targetGroups = s.groupsByWorktree[targetWorktreeId] ?? []
    const targetGroupId = proposedTargetGroupId ?? restoredEditorTargetGroupId(s, targetWorktreeId)
    const targetGroup = targetGroups.find((group) => group.id === targetGroupId) ?? {
      id: targetGroupId,
      worktreeId: targetWorktreeId,
      activeTabId: null,
      tabOrder: []
    }

    const previousSourceGroups = s.groupsByWorktree[sourceWorktreeId] ?? []
    const updatedSourceGroups = previousSourceGroups.map((group) => {
      const tabOrder = group.tabOrder.filter((id) => !movedTabIds.has(id))
      const activeTabId =
        group.activeTabId && movedTabIds.has(group.activeTabId)
          ? nextActiveIdAfterRemoval(group.tabOrder, group.recentTabIds, movedTabIds)
          : group.activeTabId
      return {
        ...group,
        activeTabId,
        tabOrder,
        recentTabIds: sanitizeRecentTabIds(
          (group.recentTabIds ?? []).filter((id) => !movedTabIds.has(id)),
          tabOrder
        )
      }
    })
    const sourceGroupState = removeEmptyEditorGroups(
      previousSourceGroups,
      updatedSourceGroups,
      movedTabIds,
      s.layoutByWorktree[sourceWorktreeId]
    )
    const destinationOrder = [
      ...targetGroup.tabOrder.filter((id) => !mappedMovedTabIds.includes(id)),
      ...mappedMovedTabIds
    ]
    const updatedTargetGroup: TabGroup = {
      ...targetGroup,
      activeTabId: mappedMovedTabIds.at(-1) ?? targetGroup.activeTabId,
      tabOrder: destinationOrder,
      recentTabIds: sanitizeRecentTabIds(
        [...(targetGroup.recentTabIds ?? []), ...mappedMovedTabIds],
        destinationOrder
      )
    }
    // Why: the migrated ids land in targetGroup only, so any sibling group holding the same id is left dangling.
    const nextTargetGroups = targetGroups.some((group) => group.id === targetGroupId)
      ? targetGroups.map((group) =>
          group.id === targetGroupId
            ? updatedTargetGroup
            : removeTabIdsFromGroup(group, mappedMovedTabIdSet)
        )
      : [
          ...targetGroups.map((group) => removeTabIdsFromGroup(group, mappedMovedTabIdSet)),
          updatedTargetGroup
        ]

    const nextSourceTabs = (s.unifiedTabsByWorktree[sourceWorktreeId] ?? []).filter(
      (tab) => !movedTabIds.has(tab.id)
    )
    const nextTargetTabs = [
      // Why: a leftover target tab carrying a migrated id would duplicate the id that destinationOrder keeps only once.
      ...(s.unifiedTabsByWorktree[targetWorktreeId] ?? []).filter(
        (tab) => !mappedMovedTabIdSet.has(tab.id)
      ),
      ...movedTabs.map((tab) => ({
        ...tab,
        id: tabIdMigration.get(tab.id) ?? tab.id,
        entityId: migrations.get(tab.entityId) ?? tab.entityId,
        groupId: targetGroupId,
        worktreeId: targetWorktreeId,
        ...(tab.executionHostId ? { executionHostId: args.targetExecutionHostId } : {})
      }))
    ]

    const sourceLayout = sourceGroupState.layout ?? null
    // Built only for the cross-workspace branch, where the source write can't touch the target key.
    const targetLayoutEntry: [string, AppState['layoutByWorktree'][string]][] =
      targetGroups.length === 0 || !s.layoutByWorktree[targetWorktreeId]
        ? [[targetWorktreeId, { type: 'leaf', groupId: targetGroupId }]]
        : []

    const nextActiveFileIdByWorktree = { ...s.activeFileIdByWorktree }
    const sourceActiveFileId = nextActiveFileIdByWorktree[sourceWorktreeId]
    if (sourceActiveFileId && movedFileIds.has(sourceActiveFileId)) {
      nextActiveFileIdByWorktree[sourceWorktreeId] =
        s.openFiles.find(
          (file) => !movedFileIds.has(file.id) && file.worktreeId === sourceWorktreeId
        )?.id ?? null
    }
    nextActiveFileIdByWorktree[targetWorktreeId] = newFileId
    const nextTabBarOrderByWorktree = { ...s.tabBarOrderByWorktree }
    nextTabBarOrderByWorktree[sourceWorktreeId] = (
      nextTabBarOrderByWorktree[sourceWorktreeId] ?? []
    ).filter((id) => !movedFileIds.has(id) && !movedTabIds.has(id))
    nextTabBarOrderByWorktree[targetWorktreeId] = [
      ...(nextTabBarOrderByWorktree[targetWorktreeId] ?? []).filter(
        (id) => !mappedMovedTabBarIds.includes(id)
      ),
      ...mappedMovedTabBarIds
    ]
    const previousActiveGroupId = s.activeGroupIdByWorktree[sourceWorktreeId]
    const sourceActiveGroupId =
      sourceGroupState.groups.length === 0
        ? null
        : (sourceGroupState.groups.find((group) => group.id === previousActiveGroupId)?.id ??
          sourceGroupState.groups[0].id)
    const tabState =
      sourceWorktreeId === targetWorktreeId
        ? rekeyRestoredEditorTabsInPlace(
            s,
            targetWorktreeId,
            migrations,
            tabIdMigration,
            args.targetExecutionHostId
          )
        : {
            activeFileIdByWorktree: nextActiveFileIdByWorktree,
            activeGroupIdByWorktree: replaceRecordEntries(s.activeGroupIdByWorktree, [
              [sourceWorktreeId, sourceActiveGroupId],
              [targetWorktreeId, targetGroupId]
            ]),
            activeTabTypeByWorktree: {
              ...s.activeTabTypeByWorktree,
              [targetWorktreeId]: 'editor' as const
            },
            groupsByWorktree: replaceRecordEntries(s.groupsByWorktree, [
              [sourceWorktreeId, sourceGroupState.groups],
              [targetWorktreeId, nextTargetGroups]
            ]),
            layoutByWorktree: replaceRecordEntries(s.layoutByWorktree, [
              [sourceWorktreeId, sourceLayout],
              ...targetLayoutEntry
            ]),
            tabBarOrderByWorktree: nextTabBarOrderByWorktree,
            unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
              [sourceWorktreeId, nextSourceTabs],
              [targetWorktreeId, nextTargetTabs]
            ])
          }

    assignResult({ ok: true, fileId: newFileId })
    return {
      patch: {
        openFiles: baseOpenFiles.map((file) =>
          file.id === source.id
            ? {
                ...file,
                id: newFileId,
                worktreeId: targetWorktreeId,
                relativePath: args.targetRelativePath,
                runtimeEnvironmentId: args.targetRuntimeEnvironmentId,
                externalSshTargetId,
                ...(args.clearReadOnly && file.liveTail !== true
                  ? { readOnly: undefined, terminalArtifactGrantId: undefined }
                  : {}),
                operationProvenance,
                pendingOwnerMigration: undefined,
                mirroredFromRuntimeSession: undefined
              }
            : file.markdownPreviewSourceFileId === source.id
              ? {
                  ...file,
                  id: previewIdMigrations.get(file.id) ?? file.id,
                  worktreeId: targetWorktreeId,
                  relativePath: args.targetRelativePath,
                  runtimeEnvironmentId: args.targetRuntimeEnvironmentId,
                  externalSshTargetId,
                  operationProvenance,
                  markdownPreviewSourceFileId: newFileId,
                  pendingOwnerMigration: undefined,
                  mirroredFromRuntimeSession: undefined
                }
              : file
        ),
        ...(settled
          ? rekeyEditorBuffers({ ...s, ...settled }, settled.openFiles, migrations, 'carry')
          : rekeyEditorBuffers(s, s.openFiles, migrations, 'carry', () => ({
              pendingOwnerMigration: undefined
            }))),
        editorDrafts: rekeyFileIdRecord(s.editorDrafts, migrations),
        editorCursorLine: rekeyFileIdRecord(s.editorCursorLine, migrations),
        markdownViewMode: rekeyFileIdRecord(s.markdownViewMode, migrations),
        markdownRichModeSizeOverride: rekeyFileIdRecord(s.markdownRichModeSizeOverride, migrations),
        editorViewMode: rekeyFileIdRecord(s.editorViewMode, migrations),
        markdownFrontmatterVisible: rekeyFileIdRecord(s.markdownFrontmatterVisible, migrations),
        markdownTableOfContentsVisible: rekeyFileIdRecord(
          s.markdownTableOfContentsVisible,
          migrations
        ),
        activeFileId: s.activeFileId ? (migrations.get(s.activeFileId) ?? s.activeFileId) : null,
        ...tabState,
        ...(s.pendingEditorReveal?.fileId && migrations.has(s.pendingEditorReveal.fileId)
          ? {
              pendingEditorReveal: {
                ...s.pendingEditorReveal,
                fileId: migrations.get(s.pendingEditorReveal.fileId)!,
                filePath: source.filePath
              }
            }
          : {}),
        ...(s.pendingEditorFocusRequest?.fileId &&
        migrations.has(s.pendingEditorFocusRequest.fileId)
          ? {
              pendingEditorFocusRequest: {
                ...s.pendingEditorFocusRequest,
                fileId: migrations.get(s.pendingEditorFocusRequest.fileId)!,
                worktreeId: targetWorktreeId
              }
            }
          : {}),
        ...(s.pendingExplorerReveal?.filePath === source.filePath &&
        s.pendingExplorerReveal.worktreeId === sourceWorktreeId
          ? {
              pendingExplorerReveal: {
                ...s.pendingExplorerReveal,
                worktreeId: targetWorktreeId
              }
            }
          : {})
      },
      activate: true,
      preferredActiveUnifiedTabId: mappedMovedTabIds.at(-1)
    }
  }
}
