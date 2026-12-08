import type { AppState } from '@/store/types'
import type { StoreObserverHost } from '../store-observer-installers'
import { resolveLinkOpenSidePlacement } from '@/lib/links/placement/adjacent-link-open-group'
import { dropTabThroughLayoutOwner } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  BOT_CHAT_NOTE_BODY,
  BOT_CHAT_RECORDS_DIRECTORY,
  BOT_CHAT_RESULTS,
  trailingBrowserTab,
  withTrailingBrowser,
  type BotChatDocuments
} from '../../../../shared/bots/bot-chat-documents'
import {
  getRuntimePathBasename,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'

export type Selection = {
  workspaceId: string
  botId: string
  sessionId: string
  groupId: string
  tabId: string
}
export type PlacedDocuments = {
  groupId: string
  workspaceId: string
  documents: BotChatDocuments
}

export function samePath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

function isManagedFile(path: string, docs: BotChatDocuments): boolean {
  const relative = relativePathInsideRoot(docs.homeFolder, path)
  if (relative === null) {
    return false
  }
  const parts = relative.split('/')
  const name = parts.at(-1)
  return (
    (name === BOT_CHAT_NOTE_BODY || name === BOT_CHAT_RESULTS) &&
    (parts.length === 1 ||
      (parts.length === 3 &&
        parts[0] === BOT_CHAT_RECORDS_DIRECTORY &&
        /^[a-zA-Z0-9_-]+$/u.test(parts[1])))
  )
}

export function closeBotDocumentViews(
  state: AppState,
  placed: PlacedDocuments,
  shouldClose: (filePath: string) => boolean
): void {
  for (const file of state.openFiles) {
    if (file.worktreeId === placed.workspaceId && !file.isDirty && shouldClose(file.filePath)) {
      state.closeFile(file.id, {
        captureRecentlyClosed: false,
        placementWorkspaceId: placed.workspaceId
      })
    }
  }
}

export function botDocumentRelativePath(path: string, docs: BotChatDocuments): string | null {
  return relativePathInsideRoot(docs.homeFolder, path)
}

/** A Home reset can collapse the old chat's empty split before its replacement arrives. */
export function restoreChatSplit(
  state: AppState,
  chat: Selection,
  documentsGroupId: string
): boolean {
  const { workspaceId, tabId, groupId } = chat
  if (groupId !== documentsGroupId || state.groupsByWorktree[workspaceId]?.length !== 1) {
    return false
  }
  return (
    (ORCA_LAYOUT_OWNER_IS_MAIN &&
      dropTabThroughLayoutOwner(workspaceId, {
        kind: 'split',
        tabId,
        groupId,
        direction: 'left'
      })) ||
    state.dropUnifiedTab(tabId, { groupId, splitDirection: 'left' })
  )
}

export function notePathMatchesSession(
  path: string,
  docs: BotChatDocuments,
  sessionId: string
): boolean {
  const spec =
    sessionId === docs.legacyHomeSessionId
      ? BOT_CHAT_NOTE_BODY
      : `${BOT_CHAT_RECORDS_DIRECTORY}/${sessionId}/${BOT_CHAT_NOTE_BODY}`
  return botDocumentRelativePath(path, docs) === spec
}

export function fileChangeIsResults(path: string, docs: BotChatDocuments): boolean {
  const relative = botDocumentRelativePath(path, docs)
  if (relative === BOT_CHAT_RESULTS || relative === BOT_CHAT_RECORDS_DIRECTORY) {
    return true
  }
  const parts = relative?.split('/') ?? []
  return (
    parts[0] === BOT_CHAT_RECORDS_DIRECTORY &&
    (parts.length === 2 || (parts.length === 3 && parts[2] === BOT_CHAT_RESULTS))
  )
}

export function documentsGroup(
  state: AppState,
  workspaceId: string,
  sourceGroupId: string | undefined,
  docs: BotChatDocuments,
  earlierGroup: string | undefined
): string | null {
  const tabs = state.unifiedTabsByWorktree[workspaceId] ?? []
  const anchor = trailingBrowserTab(tabs, docs.trailingBrowserTabId)
  const groups = state.groupsByWorktree[workspaceId] ?? []
  if (
    earlierGroup &&
    earlierGroup !== sourceGroupId &&
    groups.some((group) => group.id === earlierGroup)
  ) {
    return earlierGroup
  }
  if (
    anchor &&
    anchor.groupId !== sourceGroupId &&
    groups.some((group) => group.id === anchor.groupId)
  ) {
    return anchor.groupId
  }
  const existing = tabs.find(
    (tab) =>
      tab.groupId !== sourceGroupId &&
      state.openFiles.some(
        (file) =>
          file.id === tab.entityId &&
          file.worktreeId === workspaceId &&
          isManagedFile(file.filePath, docs)
      )
  )
  if (existing) {
    return existing.groupId
  }
  const placement = resolveLinkOpenSidePlacement({
    groups,
    sourceGroupId,
    layout: state.layoutByWorktree[workspaceId]
  })
  if (!placement) {
    return null
  }
  return 'groupId' in placement
    ? placement.groupId
    : state.createEmptySplitGroup(workspaceId, placement.split.sourceGroupId, 'right', {
        activate: false
      })
}

export function openDocument(
  store: StoreObserverHost,
  placed: PlacedDocuments,
  filePath: string,
  show: boolean
): void {
  const state = store.getState()
  const { groupId, workspaceId, documents } = placed
  const previousFocus = state.activeGroupIdByWorktree[workspaceId]
  const existingFile = state.openFiles.find(
    (file) =>
      file.worktreeId === workspaceId && samePath(file.filePath, filePath) && file.mode === 'edit'
  )
  const views = (state.unifiedTabsByWorktree[workspaceId] ?? []).filter(
    (tab) => existingFile && tab.contentType === 'editor' && tab.entityId === existingFile.id
  )
  if (views.length === 1 && views[0].groupId !== groupId) {
    state.moveUnifiedTabToGroup(views[0].id, groupId, { recordInteraction: false })
  }
  const fileId = state.openFile(
    {
      filePath,
      relativePath:
        relativePathInsideRoot(documents.homeFolder, filePath) ?? getRuntimePathBasename(filePath),
      worktreeId: workspaceId,
      language: 'markdown',
      mode: 'edit',
      runtimeEnvironmentId: null,
      ...(existingFile?.readOnly ? { readOnly: true } : {})
    },
    { targetGroupId: groupId, selection: show ? 'background' : 'none' }
  )
  state.setMarkdownViewMode(fileId, 'rich')
  state.setMarkdownFrontmatterVisible(fileId, false)
  if (show && previousFocus && previousFocus !== groupId) {
    state.focusGroup(workspaceId, previousFocus)
  }
}

export function enforceBrowserOrder(store: StoreObserverHost, placed: PlacedDocuments): void {
  const { workspaceId } = placed
  const state = store.getState()
  const anchor = trailingBrowserTab(
    state.unifiedTabsByWorktree[workspaceId] ?? [],
    placed.documents.trailingBrowserTabId
  )
  if (!anchor) {
    return
  }
  const groups = state.groupsByWorktree[workspaceId] ?? []
  if (anchor.groupId !== placed.groupId && groups.some((group) => group.id === placed.groupId)) {
    state.moveUnifiedTabToGroup(anchor.id, placed.groupId, { recordInteraction: false })
  }
  const latest = store.getState()
  const anchorGroup = latest.getTab(anchor.id)?.groupId
  const group = latest.groupsByWorktree[workspaceId]?.find((item) => item.id === anchorGroup)
  if (group) {
    const order = withTrailingBrowser(group.tabOrder, anchor.id)
    if (order !== group.tabOrder) {
      state.reorderUnifiedTabs(group.id, order, { recordInteraction: false })
    }
  }
}
