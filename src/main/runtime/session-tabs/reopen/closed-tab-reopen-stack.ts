// Main's closed-tab stack for reopen: in memory only, never saved, no TTL (closed-tab tombstones are a different record).

import type { CommandOf } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutEditorView } from '../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import { editorTabFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  LayoutEditorFile,
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'

/** Where the tab sat: its group and index, and the tab before it (null: first). */
export type ClosedTabPlace = { groupId: string; index: number; afterTabId: string | null }

type ClosedTabFields = {
  /** The id the tab had, so one close is recorded once whichever path took it. */
  closedTabId: string
  place?: ClosedTabPlace
  customTitle?: string
  color?: string
  isPinned?: true
}

/** Terminals reopen as a fresh shell at their old folder, never the old terminal or its output. */
export type ClosedTabRecord = ClosedTabFields &
  (
    | { kind: 'terminal'; startupCwd?: string; shellOverride?: string }
    | {
        kind: 'editor'
        contentType: CommandOf<'openEditorTab'>['contentType']
        /** Absent after a workspace rename moved the file: main derives it from `file`. */
        fileId?: string
        file?: LayoutEditorFile
        view?: LayoutEditorView
      }
    | {
        kind: 'browser'
        /** Empty only for a desktop's own tab whose page the close did not carry. */
        url: string
        profileId?: string
        /** The browser record's id, which a desktop's own reopen list names its tab by. */
        browserTabId: string
        /** A desktop's own tab: only that paired desktop reopens it, in its own window. */
        clientView?: string
      }
  )

// The window's caps: 10 per kind, 30 in all.
const MAX_PER_KIND = 10
const MAX_PER_WORKSPACE = 30

type ClosedTabEditorKind = CommandOf<'openEditorTab'>['contentType']

const EDITOR_KINDS: ReadonlySet<string> = new Set<ClosedTabEditorKind>([
  'editor',
  'diff',
  'conflict-review',
  'check-details',
  'git-graph'
])

function isEditorKind(kind: LayoutTab['kind']): kind is ClosedTabEditorKind {
  return EDITOR_KINDS.has(kind)
}

/** A closing tab's reopen record, or null for tabs that do not reopen (chats, simulators, rooms, previews). */
export function closedTabRecordOf(
  workspace: WorkspaceLayout,
  tabId: string,
  /** The page the closing client showed, else the server's own page row. */
  browserPage?: { url: string; profileId?: string }
): ClosedTabRecord | null {
  const tab = workspace.tabs.find((entry) => entry.id === tabId)
  if (!tab) {
    return null
  }
  const fields: ClosedTabFields = {
    closedTabId: tab.id,
    ...placeOf(workspace, tab.id),
    ...(tab.customTitle ? { customTitle: tab.customTitle } : {}),
    ...(tab.color ? { color: tab.color } : {}),
    ...(tab.isPinned ? { isPinned: true as const } : {})
  }
  if (tab.kind === 'terminal') {
    const { startupCwd, shellOverride } = tab.terminal
    return {
      ...fields,
      kind: 'terminal',
      ...(startupCwd ? { startupCwd } : {}),
      ...(shellOverride ? { shellOverride } : {})
    }
  }
  if (tab.kind === 'browser') {
    const browserTab = workspace.browserTabs?.find((entry) => entry.id === tab.entityId)
    const clientHost = browserTab?.clientHost
    const clientView = clientHost?.desktopOnly ? clientHost.pairedDeviceId : undefined
    const profileId = browserPage?.profileId ?? browserTab?.sessionProfileId ?? undefined
    // A desktop's own tab reopens from that desktop's list, so it is kept without its page too.
    return browserPage || clientView
      ? {
          ...fields,
          kind: 'browser',
          url: browserPage?.url ?? '',
          ...(profileId ? { profileId } : {}),
          browserTabId: tab.entityId,
          ...(clientView ? { clientView } : {})
        }
      : null
  }
  if (!isEditorKind(tab.kind) || tab.isPreview) {
    return null
  }
  const view = workspace.editorViews?.[tab.id]
  // A rendered preview is a throwaway view of another file, as the window's stack skips it.
  if (view?.view.mode === 'markdown-preview') {
    return null
  }
  const file = editorTabFile(workspace, tab.entityId)
  if (!file && !view) {
    return null
  }
  return {
    ...fields,
    kind: 'editor',
    contentType: tab.kind,
    fileId: tab.entityId,
    ...(file ? { file } : {}),
    ...(view ? { view } : {})
  }
}

function placeOf(workspace: WorkspaceLayout, tabId: string): { place?: ClosedTabPlace } {
  for (const group of workspace.groups) {
    const index = group.tabOrder.indexOf(tabId)
    if (index !== -1) {
      return { place: { groupId: group.id, index, afterTabId: group.tabOrder[index - 1] ?? null } }
    }
  }
  return {}
}

/** Newest first per workspace. */
export class ClosedTabReopenStack {
  private readonly byWorkspace = new Map<string, ClosedTabRecord[]>()

  push(workspaceId: string, record: ClosedTabRecord): void {
    const stack = [record, ...(this.byWorkspace.get(workspaceId) ?? [])]
    let sameKind = 0
    const kept = stack.filter((entry) => entry.kind !== record.kind || ++sameKind <= MAX_PER_KIND)
    this.byWorkspace.set(workspaceId, kept.slice(0, MAX_PER_WORKSPACE))
  }

  forgetRetainedEditor(open: CommandOf<'openEditorTab'>): void {
    const stack = this.byWorkspace.get(open.workspace)
    if (!stack || !open.fileId) {
      return
    }
    const index = stack.findIndex(
      (entry) =>
        entry.kind === 'editor' &&
        entry.closedTabId === open.retainedFromTabId &&
        entry.fileId === open.fileId &&
        entry.contentType === open.contentType
    )
    if (index !== -1) {
      stack.splice(index, 1)
      if (!stack.length) {
        this.byWorkspace.delete(open.workspace)
      }
    }
  }

  /** Puts back a record whose reopen failed where it was. */
  restore(workspaceId: string, record: ClosedTabRecord, index: number): void {
    const stack = [...(this.byWorkspace.get(workspaceId) ?? [])]
    stack.splice(index, 0, record)
    this.byWorkspace.set(workspaceId, stack)
  }

  /** Whether a record of this tab is kept already (overlapping closes of one tab record once). */
  holds(workspaceId: string, tabId: string): boolean {
    return (
      this.byWorkspace.get(workspaceId)?.some((record) => record.closedTabId === tabId) ?? false
    )
  }

  /** The newest record `viewer` may reopen: another desktop's own tab stays for that desktop. */
  popFor(
    workspaceId: string,
    viewer: string | undefined
  ): { record: ClosedTabRecord; index: number } | undefined {
    const stack = this.byWorkspace.get(workspaceId) ?? []
    const index = stack.findIndex(
      (entry) => entry.kind !== 'browser' || !entry.clientView || entry.clientView === viewer
    )
    if (index === -1) {
      return undefined
    }
    const [record] = stack.splice(index, 1)
    if (stack.length === 0) {
      this.byWorkspace.delete(workspaceId)
    }
    return { record: record!, index }
  }

  /** A renamed workspace keeps its records under its new id; `rebase` moves paths with it. */
  rename(oldWorkspaceId: string, newWorkspaceId: string, rebase: (path: string) => string): void {
    const stack = this.byWorkspace.get(oldWorkspaceId)
    if (!stack) {
      return
    }
    this.byWorkspace.delete(oldWorkspaceId)
    this.byWorkspace.set(
      newWorkspaceId,
      stack.flatMap((record) => rebased(record, rebase, oldWorkspaceId, newWorkspaceId) ?? [])
    )
  }

  drop(workspaceId: string): void {
    this.byWorkspace.delete(workspaceId)
  }
}

function rebased(
  record: ClosedTabRecord,
  rebase: (path: string) => string,
  oldWorkspaceId: string,
  newWorkspaceId: string
): ClosedTabRecord | null {
  if (record.kind === 'terminal') {
    return record.startupCwd ? { ...record, startupCwd: rebase(record.startupCwd) } : record
  }
  if (record.kind !== 'editor') {
    return record
  }
  const file = record.file && { ...record.file, filePath: rebase(record.file.filePath) }
  const view = record.view && {
    ...record.view,
    file: {
      ...record.view.file,
      filePath: rebase(record.view.file.filePath),
      ...(record.view.file.worktreeId === oldWorkspaceId ? { worktreeId: newWorkspaceId } : {})
    }
  }
  // The old file id may name the old folder or workspace: main derives a new one from the file
  // record. A tab with only its view (a diff) has no record to derive from, so a stale one goes.
  if (file) {
    const { fileId: _oldFileId, ...rest } = record
    return { ...rest, file, ...(view ? { view } : {}) }
  }
  const stale =
    view?.file.filePath !== record.view?.file.filePath ||
    view?.file.worktreeId !== record.view?.file.worktreeId ||
    (record.fileId?.includes(encodeURIComponent(oldWorkspaceId)) ?? false)
  return stale ? null : record
}
