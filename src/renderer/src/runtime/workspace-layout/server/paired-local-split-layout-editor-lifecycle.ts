// Local editor reuse and preview-replacement resolution for separate paired split layouts.

import type { PairedLocalSplitLayout } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-codec'
import { canReplacePreviewContentType } from '#shared/workspace-layout/tab-groups/tab-order'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId,
  reownedDiffEditorFileId
} from '#shared/workspace-session/workspace-session-pane-ownership'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'

type OpenEditorCommand = Extract<WindowLayoutCommand, { type: 'openEditorTab' }>

type LocalEditorTabCandidate = {
  readonly id: string
  readonly entityId: string
  readonly contentType: Tab['contentType']
  readonly isPreview?: boolean
  readonly isPinned?: boolean
}

type LocalEditorDrawnSlice = {
  groupsByWorktree?: Record<string, TabGroup[]>
  activeGroupIdByWorktree?: Record<string, string>
  unifiedTabsByWorktree?: Record<string, Tab[]>
}

function normalizedServerFileId(
  environmentId: string,
  worktreeId: string,
  command: OpenEditorCommand
): string {
  if (command.contentType === 'diff') {
    return reownedDiffEditorFileId(command.fileId, worktreeId, undefined)
  }
  const parsed = parseOwnedEditorFileId(command.fileId)
  return parsed && parsed.worktreeId === worktreeId && parsed.runtimeKey === environmentId
    ? ownedEditorFileId(parsed.filePath, worktreeId, undefined)
    : command.fileId
}

function resolveLocalGroupTabs(options: {
  worktreeId: string
  localGroupId: string
  drawn: LocalEditorDrawnSlice
  savedLocalLayout: PairedLocalSplitLayout | null
  route: ServerLayoutApplyRoute
}): LocalEditorTabCandidate[] {
  const { worktreeId, localGroupId, drawn, savedLocalLayout, route } = options
  const drawnTabs = drawn.unifiedTabsByWorktree?.[worktreeId]
  const drawnGroup = drawn.groupsByWorktree?.[worktreeId]?.find(
    (group) => group.id === localGroupId
  )
  if (drawnTabs && drawnTabs.length > 0 && drawnGroup) {
    const byId = new Map(drawnTabs.map((tab) => [tab.id, tab]))
    return drawnGroup.tabOrder.flatMap((id) => {
      const tab = byId.get(id)
      return tab
        ? [
            {
              id: tab.id,
              entityId: tab.entityId,
              contentType: tab.contentType,
              isPreview: tab.isPreview,
              isPinned: tab.isPinned
            }
          ]
        : []
    })
  }
  const savedGroup = savedLocalLayout?.groups.find((group) => group.id === localGroupId)
  const serverTabs = route.serverLayout?.()?.tabs
  if (!savedGroup || !serverTabs || serverTabs.length === 0) {
    return []
  }
  const serverByDesktopId = new Map(serverTabs.map((tab) => [route.desktopTabId(tab.id), tab]))
  return savedGroup.tabIds.flatMap((desktopId) => {
    const tab = serverByDesktopId.get(desktopId)
    return tab
      ? [
          {
            id: desktopId,
            entityId: tab.entityId,
            contentType: tab.kind,
            isPreview: tab.isPreview,
            isPinned: tab.isPinned
          }
        ]
      : []
  })
}

/**
 * Resolve group-specific editor same-file reuse and preview replacement against THIS device's
 * local target group before `groupId` is stripped from `openEditorTab`.
 */
export function resolveSeparateEditorLifecycle(options: {
  environmentId: string
  worktreeId: string
  command: OpenEditorCommand
  route: ServerLayoutApplyRoute
  drawn: LocalEditorDrawnSlice
  savedLocalLayout: PairedLocalSplitLayout | null
  isNewSplit: boolean
}): {
  reuseTabId: string | null
  replacePreviewTabId?: string | null
  replacedPreviewIndex?: number
} {
  const { environmentId, worktreeId, command, route, drawn, savedLocalLayout, isNewSplit } = options
  if (isNewSplit) {
    return {
      reuseTabId: null,
      ...(command.preview ? { replacePreviewTabId: null } : {})
    }
  }
  const localGroupId =
    command.groupId ??
    drawn.activeGroupIdByWorktree?.[worktreeId] ??
    savedLocalLayout?.activeGroupId ??
    savedLocalLayout?.groups[0]?.id
  if (!localGroupId) {
    return {
      reuseTabId: null,
      ...(command.preview ? { replacePreviewTabId: null } : {})
    }
  }
  const tabsInGroup = resolveLocalGroupTabs({
    worktreeId,
    localGroupId,
    drawn,
    savedLocalLayout,
    route
  })
  const serverFileId = normalizedServerFileId(environmentId, worktreeId, command)
  const matchingExisting = tabsInGroup.find(
    (tab) =>
      tab.id !== command.tabId &&
      tab.contentType === command.contentType &&
      (tab.entityId === command.fileId || tab.entityId === serverFileId)
  )
  const reuseTabId = matchingExisting ? (route.serverTabId(matchingExisting.id) ?? null) : null
  if (!command.preview) {
    return { reuseTabId }
  }
  const dirtyIds = new Set(command.dirtyTabIds ?? [])
  const previewIndex = tabsInGroup.findIndex(
    (tab) =>
      tab.isPreview === true &&
      !tab.isPinned &&
      canReplacePreviewContentType(command.contentType, tab.contentType) &&
      !dirtyIds.has(tab.id)
  )
  const previewTab = previewIndex !== -1 ? tabsInGroup[previewIndex] : undefined
  const replacePreviewTabId = previewTab ? (route.serverTabId(previewTab.id) ?? null) : null
  return {
    reuseTabId,
    replacePreviewTabId,
    ...(replacePreviewTabId && previewIndex !== -1 ? { replacedPreviewIndex: previewIndex } : {})
  }
}
