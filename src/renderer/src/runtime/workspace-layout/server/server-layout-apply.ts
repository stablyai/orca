// Route supported layout intents to paired main under its IDs only when frames draw the workspace and layout.intents.v1 is supported. Close/start/name RPCs retain server terminal-side effects. Editor opens preserve window-proposed IDs.

import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { translateDrawnGroupRatios } from '../commands/layout-apply-group-ratios'

import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { AppState } from '@/store/types'
import type { LayoutApplyHandlers, WindowLayoutCommand } from '../commands/layout-apply-send'
import { serverLayoutApplyRoute, type ServerLayoutApplyRoute } from './server-layout-apply-routes'
import { serverEditorFileId, serverEditorViewFile } from './server-layout-editor-ids'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId,
  reownedDiffEditorFileId
} from '#shared/workspace-session/workspace-session-pane-ownership'
import { areDesktopOwnBrowserEntries, isDesktopOwnBrowserTab } from './desktop-own-browser-tab'
import { closesOnServerLayout } from './server-rowless-tab-close'
import {
  desktopResultForServerCommand,
  isRemoteClientRoutedCommand,
  routesSplitCommandThroughDesktopMain,
  translateRemoteClientLayoutCommand,
  type ServerRemoteClientDrawn
} from './server-remote-client-apply'

/** Server main accepts placement, pane resize/move, props/nonterminal names, chat panes, default-tabs marks, editor opens/preview promotions, a desktop's own browser tabs (open, pages, close) and closes of tabs session.tabs cannot name. Never send other close/start/sleep/wake intents: local-window close assumes terminals already stopped, and terminal lifecycle needs server RPC side effects. */
const SERVER_ROUTED_LAYOUT_COMMANDS = [
  'moveTab',
  'splitGroup',
  'createEmptyGroup',
  'closeEmptyGroup',
  'setGroupRatios',
  'setPaneRatios',
  'equalizePanes',
  'movePane',
  'movePaneToTab',
  'setTabProps',
  'setChatPane',
  'renameTab',
  'movePaneToNewTab',
  'setDefaultTabsApplied',
  'openEditorTab',
  'promotePreviewTab',
  'clearEditorFileUntitled',
  'openBrowserTab',
  'openBrowserPage',
  'closeBrowserPage',
  'openRoomTab',
  'closeTabs'
] as const satisfies readonly WindowLayoutCommand['type'][]

type ServerRoutedCommand = Extract<
  WindowLayoutCommand,
  { type: (typeof SERVER_ROUTED_LAYOUT_COMMANDS)[number] }
>

const ROUTED: ReadonlySet<string> = new Set(SERVER_ROUTED_LAYOUT_COMMANDS)

function isServerRouted(
  command: WindowLayoutCommand,
  drawn: ServerMoveDrawnTabs,
  environmentId: string,
  worktreeId: string
): command is ServerRoutedCommand {
  // A terminal's own name goes by terminal.rename, which also names the server's terminal.
  if (command.type === 'renameTab' && command.kind === 'custom') {
    return !isWebTerminalSurfaceTabId(command.tabId)
  }
  // This desktop's guess that a launched agent exited must not clear the server's relaunch record.
  if (command.type === 'setTabProps' && command.clearLaunchAgent) {
    return false
  }
  // Only this desktop's own browser tab: a server's page is created there (browser.tabCreate).
  if (command.type === 'openBrowserTab') {
    return command.clientHost?.desktopOnly === true
  }
  // Its pages and close too; a server tab's go by browser.tabCreate/tabClose, a terminal's by its RPC.
  if (command.type === 'openBrowserPage' || command.type === 'closeBrowserPage') {
    return isDesktopOwnBrowserTab(drawn, worktreeId, command.browserTabId)
  }
  // Editor tabs close by session.tabs.close, except one it lists no row for (#68892).
  if (command.type === 'closeTabs') {
    return (
      areDesktopOwnBrowserEntries(drawn, worktreeId, command.tabIds) ||
      closesOnServerLayout(environmentId, worktreeId, command.tabIds[0])
    )
  }
  return ROUTED.has(command.type)
}

/** An intent as it goes to a server's main, and how its answer shows here. */
type ServerLayoutApply = {
  route: ServerLayoutApplyRoute
  command: WindowLayoutCommand
  /** Set when desktop main runs ownership routing (claim joining/quiesce) before forwarding to the server:
   *  the workspace named with its host, since a bare id reads as local there. */
  desktopMainWorkspace?: string
}

/** The window's drawn tabs, which place a routed move among the server's tabs. */
export type ServerMoveDrawnTabs = Partial<Pick<AppState, 'groupsByWorktree'>> &
  ServerRemoteClientDrawn

/** Null when the change is not sent to the paired server, e.g. a command it does not take, a workspace no server frames draw, or a
 *  tab the server's frames do not hold. */
export function serverLayoutApplyFor(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  drawn: ServerMoveDrawnTabs = {}
): ServerLayoutApply | null {
  const baseRouted = isServerRouted(command, drawn, environmentId, worktreeId)
  const remoteClientRouted = !baseRouted && isRemoteClientRoutedCommand(command, drawn, worktreeId)
  if (!baseRouted && !remoteClientRouted) {
    return null
  }
  const route = serverLayoutApplyRoute(environmentId, worktreeId)
  if (!route) {
    return null
  }
  if (!route.holdsEmptyGroups && namesWindowEmptyGroup(command, drawn, worktreeId)) {
    // An older server holds none of the window's empty groups and would refuse, redrawing the pane
    // away: they stay the window's.
    return null
  }
  if (routesSplitCommandThroughDesktopMain(environmentId, worktreeId, command)) {
    const hostId = toRuntimeExecutionHostId(environmentId)
    return { route, command, desktopMainWorkspace: composeWorktreeHostIdentity(hostId, worktreeId) }
  }
  if (remoteClientRouted) {
    const translated = translateRemoteClientLayoutCommand(command, worktreeId, route, drawn)
    return translated ? { route, command: translated } : null
  }
  if (command.type === 'setGroupRatios') {
    if (!route.guardsDrawnGroupRatios) {
      return { route, command }
    }
    return {
      route,
      command: translateDrawnGroupRatios(command, route.serverLayout?.(), {
        worktreeId,
        browserTabs: drawn.browserTabsByWorktree?.[worktreeId] ?? []
      })
    }
  }
  if (
    command.type === 'createEmptyGroup' ||
    command.type === 'closeEmptyGroup' ||
    command.type === 'setDefaultTabsApplied' ||
    command.type === 'openBrowserTab' ||
    command.type === 'openBrowserPage' ||
    command.type === 'closeBrowserPage' ||
    command.type === 'openRoomTab'
  ) {
    // Group ids are the server's own: frames carry them unchanged; the mark names no tab; a browser tab keeps its ids.
    return { route, command }
  }
  if (command.type === 'openEditorTab') {
    // A new tab has no server id yet: editor tab ids are kept, so the proposed one is the server's.
    const opened = serverEditorOpen(worktreeId, command)
    // Draft-holding tabs under the server's ids; one it never held is no preview it could replace.
    const dirtyTabIds = command.dirtyTabIds?.flatMap((id) => route.serverTabId(id) ?? [])
    return { route, command: dirtyTabIds ? { ...opened, dirtyTabIds } : opened }
  }
  if (command.type === 'clearEditorFileUntitled') {
    // Translate desktop's server-owned file id to the server's own (unowned) file id.
    const parsed = parseOwnedEditorFileId(command.fileId)
    const fileId =
      parsed && parsed.worktreeId === worktreeId && parsed.runtimeKey === environmentId
        ? ownedEditorFileId(parsed.filePath, worktreeId, undefined)
        : command.fileId
    return { route, command: { ...command, fileId } }
  }
  if (command.type === 'closeTabs') {
    // A tab the server's frames never held is this desktop's alone to close.
    const serverTabId = route.serverTabId(command.tabIds[0])
    return serverTabId ? { route, command: { ...command, tabIds: [serverTabId] } } : null
  }
  const tabId = route.serverTabId(command.tabId)
  if (!tabId) {
    return null
  }
  if (command.type === 'movePaneToTab') {
    const targetTabId = route.serverTabId(command.targetTabId)
    const pane = route
      .serverLayout?.()
      ?.tabs.find((tab) => tab.id === tabId)
      ?.terminal?.panes.find((p) => p.leafId === command.leafId)
    if (
      !route.movesPanesToTabs ||
      !targetTabId ||
      !pane?.ptyId ||
      !pane.terminalHandle ||
      pane.status ||
      toRemoteRuntimePtyId(pane.terminalHandle, environmentId) !== command.expectedPtyId
    ) {
      return null
    }
    return { route, command: { ...command, tabId, targetTabId, expectedPtyId: pane.ptyId } }
  }
  if (command.type === 'moveTab') {
    const order = drawnGroupOrder(drawn, worktreeId, command.toGroupId)
    return {
      route,
      command: order ? serverMove(command, tabId, route, order) : anchored(command, tabId, route)
    }
  }
  if (command.type === 'renameTab' && command.kind !== 'aiVault' && command.expected) {
    // Paired servers store their own workspaces under 'local'; mismatched hosts fail closed to ''.
    const routedHostId = toRuntimeExecutionHostId(environmentId)
    const executionHostId =
      canonicalExecutionHostId(command.expected.executionHostId) === routedHostId
        ? LOCAL_EXECUTION_HOST_ID
        : ''
    return {
      route,
      command: { ...command, tabId, expected: { ...command.expected, executionHostId } }
    }
  }
  // The desktop's terminal id is not the server's; that main names the moved terminal itself.
  return command.type === 'movePaneToNewTab'
    ? {
        route,
        command: { ...command, tabId, windowDetach: { ...command.windowDetach, ptyId: null } }
      }
    : { route, command: { ...command, tabId } }
}

function namesWindowEmptyGroup(
  command: WindowLayoutCommand,
  drawn: ServerMoveDrawnTabs,
  worktreeId: string
): boolean {
  if (command.type === 'createEmptyGroup' || command.type === 'closeEmptyGroup') {
    return true
  }
  const groupId =
    command.type === 'moveTab' || command.type === 'moveTabs'
      ? command.toGroupId
      : command.type === 'splitGroup'
        ? command.besideGroupId
        : undefined
  return (
    groupId !== undefined &&
    (drawn.groupsByWorktree?.[worktreeId] ?? []).some(
      (group) => group.id === groupId && group.tabOrder.length === 0
    )
  )
}

type EditorOpen = Extract<WindowLayoutCommand, { type: 'openEditorTab' }>

/** An editor open under the server's ids: its own file id, and a record owned by no environment. */
export function serverEditorOpen(worktreeId: string, command: EditorOpen): EditorOpen {
  const { file, view, ...open } = command
  const rest = view ? { ...open, view: { ...view, file: serverEditorViewFile(view.file) } } : open
  const fileId =
    command.contentType === 'diff'
      ? reownedDiffEditorFileId(command.fileId, worktreeId, undefined)
      : serverEditorFileId(command.fileId, worktreeId, file ? [file] : [])
  if (!file) {
    return { ...rest, fileId }
  }
  const { runtimeEnvironmentId: _desktopOwner, ...serverFile } = file
  return { ...rest, fileId, file: serverFile }
}

type MoveTab = Extract<WindowLayoutCommand, { type: 'moveTab' }>

/** A group's tabs that have a row: a hidden launch slot is not one. */
export function drawnGroupOrder(
  drawn: ServerMoveDrawnTabs,
  worktreeId: string,
  groupId: string
): string[] | undefined {
  const order = drawn.groupsByWorktree?.[worktreeId]?.find(
    (group) => group.id === groupId
  )?.tabOrder
  const rows = drawn.unifiedTabsByWorktree?.[worktreeId]
  if (!order || !rows) {
    return undefined
  }
  const ids = new Set(rows.map((tab) => tab.id))
  return order.filter((id) => ids.has(id))
}

/**
 * A move placed among the server's tabs: this desktop's own tabs and any the server does not hold
 * are skipped, so the anchor is the nearest server tab before the slot and the index counts only
 * server tabs.
 */
export function serverMove(
  command: MoveTab,
  tabId: string,
  route: Pick<ServerLayoutApplyRoute, 'serverTabId'>,
  desktopOrder: readonly string[]
): MoveTab {
  const others = desktopOrder.filter((id) => id !== command.tabId)
  const after = command.afterTabId ? others.indexOf(command.afterTabId) : -1
  const slot =
    command.afterTabId === null
      ? 0
      : after !== -1
        ? after + 1
        : Math.min(Math.max(command.index, 0), others.length)
  const serverBefore = others.slice(0, slot).flatMap((id) => route.serverTabId(id) ?? [])
  return { ...command, tabId, index: serverBefore.length, afterTabId: serverBefore.at(-1) ?? null }
}

/** With no drawn order: an anchor the server does not hold is dropped, never sent raw, so its main
 *  uses `index`. */
function anchored(command: MoveTab, tabId: string, route: ServerLayoutApplyRoute): MoveTab {
  if (!command.afterTabId) {
    return { ...command, tabId }
  }
  const { afterTabId, ...rest } = command
  const serverAnchor = route.serverTabId(afterTabId)
  return serverAnchor ? { ...rest, tabId, afterTabId: serverAnchor } : { ...rest, tabId }
}

/**
 * Shows a server's answer. A refusal, or a call that never reached it, redraws the workspace from
 * the server's frames: nothing applies here instead, since only that main changes its layout.
 */
export function handleServerLayoutReply(
  server: ServerLayoutApply,
  type: WindowLayoutCommand['type'],
  reply: LayoutApplyReply | null,
  handlers: LayoutApplyHandlers
): void {
  if (reply?.ok) {
    const result = server.desktopMainWorkspace
      ? reply.result
      : desktopResultForServerCommand(reply.result, server.route, server.command)
    handlers.apply(result, {
      framesKey: server.route.environmentId,
      routed: true
    })
    return
  }
  const code = reply ? reply.code : 'call_failed'
  console.warn(`[layout-owner] ${type} refused by the server:`, code)
  server.route.redraw()
  handlers.refused?.(code)
}
