// Records user-closed tabs of main-owned workspaces and reopens them through the existing create/open paths.

import { randomUUID } from 'node:crypto'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { tabOrderAnchor } from '../../../../shared/workspace-layout/tab-groups/tab-order'
import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeSessionTabsReopenClosedResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closedTabRecordOf,
  type ClosedTabPlace,
  type ClosedTabRecord,
  type ClosedTabReopenStack
} from './closed-tab-reopen-stack'

export type ClosedTabReopenHost = {
  stack: ClosedTabReopenStack
  resolveWorktreeId: (selector: string) => Promise<string>
  /** Main's layout of the workspace; undefined when main does not own it. */
  layoutWorkspace: (worktreeId: string) => WorkspaceLayout | undefined
  /** The saved tab-bar id of a tab by its kind and entity, read fresh after a write. */
  tabIdOf: (worktreeId: string, kind: 'terminal' | 'browser', entityId: string) => string | null
  browserPageOf: (
    worktreeId: string,
    browserTabId: string
  ) => { url: string; profileId?: string } | undefined
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
  /** Starts a shell through main's pane start; answers its terminal tab's entity id. */
  createTerminal: (
    worktreeId: string,
    terminal: { cwd?: string; shellOverride?: string; groupId?: string }
  ) => Promise<string>
  /** Opens a page; answers its browser tab's entity id. */
  createBrowser: (
    worktreeId: string,
    page: { url: string; profileId?: string; groupId?: string }
  ) => Promise<string | null>
  publishRows: (worktreeId: string) => void
  /** Moves the asking client's own selection to a reopened tab (creates of terminals and pages do it themselves). */
  showToCaller: (worktreeId: string, tabId: string) => Promise<void>
}

function closingRecord(
  host: ClosedTabReopenHost,
  worktreeId: string,
  workspace: WorkspaceLayout,
  tabId: string,
  /** The page the closing window showed; a desktop's own page has no row here. */
  closedPageUrl?: string
): ClosedTabRecord | null {
  const tab = workspace.tabs.find((entry) => entry.id === tabId)
  if (!tab) {
    return null
  }
  const page =
    tab.kind !== 'browser'
      ? undefined
      : (host.browserPageOf(worktreeId, tab.entityId) ??
        (closedPageUrl ? { url: closedPageUrl } : undefined))
  return closedTabRecordOf(workspace, tab.id, page)
}

/** Runs main's closeTabs and records each tab a user close took (terminal closes from any client end here). */
export async function recordingLayoutClose(
  host: ClosedTabReopenHost,
  command: WindowLayoutCommand,
  apply: () => Promise<LayoutApplyReply>
): Promise<LayoutApplyReply> {
  if (command.type !== 'closeTabs' || command.recordClose !== 'user') {
    return apply()
  }
  const workspace = host.layoutWorkspace(command.workspace)
  const records = workspace
    ? command.tabIds.map((tabId) =>
        closingRecord(host, command.workspace, workspace, tabId, command.closedPageUrl)
      )
    : []
  const reply = await apply()
  if (reply.ok && !reply.result.alreadyClosed) {
    for (const record of records) {
      // Overlapping closes of one tab both read it before either ran: keep one record.
      if (
        record &&
        reply.result.closed?.includes(record.closedTabId) &&
        !host.stack.holds(command.workspace, record.closedTabId)
      ) {
        host.stack.push(command.workspace, record)
      }
    }
  }
  return reply
}

/** Runs a session-tab close and records the tab when it left main's layout by a path other than closeTabs (headless editors and pages). */
export async function recordingUserClose<T extends RuntimeMobileSessionTabCloseResult>(
  host: ClosedTabReopenHost,
  worktreeSelector: string,
  rowId: string,
  close: () => Promise<T>
): Promise<T> {
  const worktreeId = await host.resolveWorktreeId(worktreeSelector)
  const workspace = host.layoutWorkspace(worktreeId)
  // An editor's row is named by its tab, a page's by its browser tab; terminals record in closeTabs.
  const tab = workspace?.tabs.find(
    (entry) => entry.id === rowId || (entry.kind === 'browser' && entry.entityId === rowId)
  )
  const record = workspace && tab ? closingRecord(host, worktreeId, workspace, tab.id) : null
  const outcome = await close()
  // Terminals (and their pane closes) record in closeTabs; a refusal or a close the window may still decline records nothing.
  if (
    tab &&
    tab.kind !== 'terminal' &&
    record &&
    outcome.retirementConfirmed &&
    !outcome.refused &&
    !host.stack.holds(worktreeId, record.closedTabId)
  ) {
    host.stack.push(worktreeId, record)
  }
  return outcome
}

/** `viewer`: the paired desktop asking, which alone reopens its own browser tabs (in its window). */
export async function reopenClosedTab(
  host: ClosedTabReopenHost,
  worktreeSelector: string,
  viewer?: string
): Promise<RuntimeSessionTabsReopenClosedResult> {
  const worktreeId = await host.resolveWorktreeId(worktreeSelector)
  const popped = host.stack.popFor(worktreeId, viewer)
  if (!popped) {
    return { reopened: false }
  }
  const { record, index } = popped
  const workspace = host.layoutWorkspace(worktreeId)
  // A closed group's tab takes main's fallback placement.
  const place =
    record.place && workspace?.groups.some((group) => group.id === record.place?.groupId)
      ? record.place
      : undefined
  if (record.kind === 'browser' && record.clientView) {
    // Its page runs in the asking desktop's own webview: that desktop makes it, as it made it first.
    return {
      reopened: 'client',
      browser: {
        browserTabId: record.browserTabId,
        url: record.url,
        ...(record.profileId ? { profileId: record.profileId } : {}),
        ...(place ? { groupId: place.groupId, index: place.index } : {}),
        ...(record.customTitle ? { customTitle: record.customTitle } : {}),
        ...(record.color ? { color: record.color } : {}),
        ...(record.isPinned ? { isPinned: true as const } : {})
      }
    }
  }
  let tabId: string | null
  try {
    tabId = await createFor(host, worktreeId, record, place)
  } catch (error) {
    // Nothing reopened: keep the record for the next try.
    host.stack.restore(worktreeId, record, index)
    throw error
  }
  if (!tabId) {
    return { reopened: false }
  }
  await restoreTabFields(host, worktreeId, tabId, record, place)
  host.publishRows(worktreeId)
  if (record.kind === 'editor') {
    await host.showToCaller(worktreeId, tabId)
  }
  return { reopened: true, tabId }
}

async function createFor(
  host: ClosedTabReopenHost,
  worktreeId: string,
  record: ClosedTabRecord,
  place: ClosedTabPlace | undefined
): Promise<string | null> {
  // The group only: moveTab then puts the tab at its index.
  const at = place ? { groupId: place.groupId } : {}
  if (record.kind === 'terminal') {
    const entityId = await host.createTerminal(worktreeId, {
      ...at,
      ...(record.startupCwd ? { cwd: record.startupCwd } : {}),
      ...(record.shellOverride ? { shellOverride: record.shellOverride } : {})
    })
    return host.tabIdOf(worktreeId, 'terminal', entityId)
  }
  if (record.kind === 'browser') {
    const entityId = await host.createBrowser(worktreeId, {
      ...at,
      url: record.url,
      ...(record.profileId ? { profileId: record.profileId } : {})
    })
    return entityId ? host.tabIdOf(worktreeId, 'browser', entityId) : null
  }
  const reply = await host.applyLayoutCommand({
    type: 'openEditorTab',
    workspace: worktreeId,
    tabId: randomUUID(),
    contentType: record.contentType,
    ...(record.fileId ? { fileId: record.fileId } : {}),
    ...(record.file ? { file: record.file } : {}),
    ...(record.view ? { view: record.view } : {}),
    ...(place ? { groupId: place.groupId, index: place.index } : {})
  })
  if (!reply.ok) {
    throw new Error(reply.code)
  }
  return reply.result.tabId ?? null
}

function placeWithinPinPartition(
  layout: WorkspaceLayout | undefined,
  tabId: string,
  isPinned: boolean,
  place: ClosedTabPlace
): ClosedTabPlace {
  const group = layout?.groups.find((entry) => entry.id === place.groupId)
  if (!layout || !group) {
    return place
  }
  const order = group.tabOrder.filter((id) => id !== tabId)
  const anchorIndex = place.afterTabId === null ? -1 : order.indexOf(place.afterTabId)
  const savedIndex = place.afterTabId === null || anchorIndex >= 0 ? anchorIndex + 1 : place.index
  const pinnedIds = new Set(layout.tabs.filter((tab) => tab.isPinned).map((tab) => tab.id))
  // A bot's unpinned Home can precede the pinned tabs.
  const pinnedEnd = order.findLastIndex((id) => pinnedIds.has(id)) + 1
  // Why: only an unpinned tab can land inside a pinned run that grew after it closed.
  const index = isPinned ? savedIndex : Math.max(savedIndex, pinnedEnd)
  const boundedIndex = Math.min(index, order.length)
  return { ...place, index: boundedIndex, afterTabId: tabOrderAnchor(order, boundedIndex) ?? null }
}

/** Puts the new tab back at its index and gives it its old name, color and pin. */
async function restoreTabFields(
  host: ClosedTabReopenHost,
  workspace: string,
  tabId: string,
  record: ClosedTabRecord,
  place: ClosedTabPlace | undefined
): Promise<void> {
  const commands: WindowLayoutCommand[] = []
  if (place) {
    const position = placeWithinPinPartition(
      host.layoutWorkspace(workspace),
      tabId,
      record.isPinned === true,
      place
    )
    commands.push({
      type: 'moveTab',
      workspace,
      tabId,
      toGroupId: position.groupId,
      index: position.index,
      afterTabId: position.afterTabId,
      ...(record.isPinned ? { isPinned: true } : {})
    })
  }
  if (record.color || (record.isPinned && !place)) {
    commands.push({
      type: 'setTabProps',
      workspace,
      tabId,
      ...(record.color ? { color: record.color } : {}),
      ...(record.isPinned && !place ? { isPinned: true } : {})
    })
  }
  if (record.customTitle) {
    commands.push({
      type: 'renameTab',
      workspace,
      tabId,
      kind: 'custom',
      title: record.customTitle
    })
  }
  for (const command of commands) {
    const reply = await host.applyLayoutCommand(command)
    if (!reply.ok) {
      // The tab is back; a lost position or name is not worth failing the reopen.
      console.warn(`[closed-tab-reopen] ${command.type} refused:`, reply.code)
    }
  }
}
