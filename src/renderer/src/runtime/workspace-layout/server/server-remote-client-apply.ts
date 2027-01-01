// Translates the 9 layout.remoteClient.v1 commands from desktop IDs to paired-server IDs.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { getWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  CommandOf,
  EditorFileRename,
  LayoutCommandResult
} from '#shared/workspace-layout/workspace-layout-command-types'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId,
  reownedDiffEditorFileId
} from '#shared/workspace-session/workspace-session-pane-ownership'
import type { LayoutEditorFile } from '#shared/workspace-layout/workspace-layout-model'
import { movesWholeTab } from '#shared/workspace-layout/commands/workspace-layout-whole-tab-move'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import {
  createDesktopEditorEntityIdResolver,
  serverEditorViewFile
} from './server-layout-editor-ids'
import { serverLayoutApplyRoute, type ServerLayoutApplyRoute } from './server-layout-apply-routes'
import { isDesktopOwnBrowserTab, type DesktopBrowserPages } from './desktop-own-browser-tab'
import { translateMoveTabsSteps, type ServerMoveTabsDrawn } from './server-remote-client-move-tabs'

/** Additional commands routed to paired servers advertising layout.remoteClient.v1. */
export const SERVER_REMOTE_CLIENT_LAYOUT_COMMANDS = [
  'moveTabs',
  'moveTabToWorkspace',
  'renameEditorFiles',
  'renamePane',
  'replaceTabContent',
  'setBrowserTabProfile',
  'startPane',
  'restartPane',
  'sleep',
  'wake'
] as const satisfies readonly WindowLayoutCommand['type'][]

type ServerRemoteClientCommand = Extract<
  WindowLayoutCommand,
  { type: (typeof SERVER_REMOTE_CLIENT_LAYOUT_COMMANDS)[number] }
>

const REMOTE_CLIENT_ROUTED: ReadonlySet<string> = new Set(SERVER_REMOTE_CLIENT_LAYOUT_COMMANDS)

// Note: closeTabs/closeEmptyGroup/setGroupRatios from tab windows stay direct-to-server; the window sends only what it draws and main prunes emptied claims on the frame.
const SPLIT_OWNERSHIP_COMMANDS: ReadonlySet<string> = new Set([
  'splitGroup',
  'createEmptyGroup',
  'moveTab',
  'moveTabs'
])

/** Route group splits/moves on a split pure-client paired workspace through desktop main for claim joining and quiesce. */
export function routesSplitCommandThroughDesktopMain(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand
): boolean {
  if (!SPLIT_OWNERSHIP_COMMANDS.has(command.type)) {
    return false
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  return getWindowOwnershipSnapshot().claims.some((win) =>
    win.claims.some(
      (claim) =>
        claim.kind === 'group' && claim.hostId === hostId && claim.workspaceKey === worktreeId
    )
  )
}

export type ServerRemoteClientDrawn = DesktopBrowserPages &
  WorktreeRuntimeOwnerState &
  ServerMoveTabsDrawn

export function isRemoteClientRoutedCommand(
  command: WindowLayoutCommand,
  drawn: ServerRemoteClientDrawn,
  worktreeId: string
): command is ServerRemoteClientCommand {
  if (!REMOTE_CLIENT_ROUTED.has(command.type)) {
    return false
  }
  if (command.type === 'replaceTabContent') {
    return isDesktopOwnBrowserTab(drawn, worktreeId, command.replacement.browserTabId)
  }
  if (command.type === 'setBrowserTabProfile') {
    return isDesktopOwnBrowserTab(drawn, worktreeId, command.browserTabId)
  }
  // Server owns live/quit sleeping records; route only non-recordOnly pane sleep/wake actions.
  if (command.type === 'sleep' || command.type === 'wake') {
    return !('recordOnly' in command && command.recordOnly)
  }
  return true
}

function stripDesktopOwner(file: LayoutEditorFile): LayoutEditorFile {
  const { runtimeEnvironmentId: _desktopOwner, ...serverFile } = file
  return serverFile
}

function serverEditorIdForWorktree(
  fileId: string,
  worktreeId: string,
  environmentId: string
): string {
  const parsed = parseOwnedEditorFileId(fileId)
  if (parsed && parsed.worktreeId === worktreeId && parsed.runtimeKey === environmentId) {
    return ownedEditorFileId(parsed.filePath, worktreeId, undefined)
  }
  return reownedDiffEditorFileId(fileId, worktreeId, undefined)
}

/** Resolve an existing desktop editor entityId to the exact entityId held in the server's layout (handling bare-path legacy tabs too). */
function existingServerEditorEntityId(
  desktopEntityId: string,
  worktreeId: string,
  route: ServerLayoutApplyRoute
): string {
  const layout = route.serverLayout?.()
  if (layout) {
    const resolve = createDesktopEditorEntityIdResolver(layout, route.environmentId)
    const matched = layout.tabs.find((tab) => resolve(tab.entityId) === desktopEntityId)
    if (matched) {
      return matched.entityId
    }
  }
  return serverEditorIdForWorktree(desktopEntityId, worktreeId, route.environmentId)
}

function translateEditorRenames(
  renames: readonly EditorFileRename[],
  worktreeId: string,
  route: ServerLayoutApplyRoute
): EditorFileRename[] {
  return renames.map((rename) => ({
    fileId: existingServerEditorEntityId(rename.fileId, worktreeId, route),
    // No record or view would lead the server's own id back to this tab (an Explorer Host file).
    newFileId:
      rename.record || rename.view
        ? serverEditorIdForWorktree(rename.newFileId, worktreeId, route.environmentId)
        : rename.newFileId,
    ...(rename.record
      ? {
          record: {
            fromFilePath: rename.record.fromFilePath,
            file: stripDesktopOwner(rename.record.file)
          }
        }
      : {}),
    ...(rename.view
      ? { view: { ...rename.view, file: serverEditorViewFile(rename.view.file) } }
      : {})
  }))
}

function isSamePairedEnvironment(
  environmentId: string,
  targetWorktreeId: string,
  drawn: ServerRemoteClientDrawn
): boolean {
  if (serverLayoutApplyRoute(environmentId, targetWorktreeId) !== null) {
    return true
  }
  return runtimeEnvironmentIdUnlessTwin(drawn, targetWorktreeId) === environmentId
}

function translatePaneKey(paneKey: string, serverTabId: string): string | null {
  const parsed = parsePaneKey(paneKey)
  return parsed ? makePaneKey(serverTabId, parsed.leafId) : null
}

/** Translate one `layout.remoteClient.v1` command from desktop IDs to server IDs; null keeps caller fallback. */
export function translateRemoteClientLayoutCommand(
  command: ServerRemoteClientCommand,
  worktreeId: string,
  route: ServerLayoutApplyRoute,
  drawn: ServerRemoteClientDrawn
): WindowLayoutCommand | null {
  if (command.type === 'replaceTabContent' || command.type === 'setBrowserTabProfile') {
    return command
  }
  if (command.type === 'renamePane') {
    const tabId = route.serverTabId(command.tabId)
    return tabId ? { ...command, tabId } : null
  }
  if (command.type === 'startPane' || command.type === 'restartPane') {
    const tabId = route.serverTabId(command.tabId)
    const paneKey = tabId ? translatePaneKey(command.paneKey, tabId) : null
    return tabId && paneKey ? { ...command, tabId, paneKey } : null
  }
  if (command.type === 'sleep') {
    if (command.recordOnly) {
      return null
    }
    const tabId = route.serverTabId(command.tabId)
    if (!tabId) {
      return null
    }
    const paneKeys: string[] = []
    for (const pk of command.paneKeys) {
      const mapped = translatePaneKey(pk, tabId)
      if (!mapped) {
        return null
      }
      paneKeys.push(mapped)
    }
    const records: typeof command.records = []
    for (const record of command.records) {
      const mapped = translatePaneKey(record.paneKey, tabId)
      if (!mapped) {
        return null
      }
      records.push({ ...record, tabId, paneKey: mapped })
    }
    return { type: 'sleep', tabId, paneKeys, records }
  }
  if (command.type === 'wake') {
    if ('recordOnly' in command && command.recordOnly) {
      return null
    }
    const tabId = route.serverTabId(command.tabId)
    const paneKey = tabId ? translatePaneKey(command.paneKeys[0], tabId) : null
    return tabId && paneKey ? { type: 'wake', tabId, paneKeys: [paneKey] } : null
  }
  if (command.type === 'moveTabs') {
    const moves = translateMoveTabsSteps(command, worktreeId, route, drawn)
    return moves ? { ...command, moves } : null
  }
  if (command.type === 'renameEditorFiles') {
    const renames = translateEditorRenames(command.renames, worktreeId, route)
    if (!command.alsoIn || command.alsoIn.length === 0) {
      return { type: 'renameEditorFiles', renames }
    }
    const alsoIn: NonNullable<CommandOf<'renameEditorFiles'>['alsoIn']> = []
    for (const part of command.alsoIn) {
      const partRoute = serverLayoutApplyRoute(route.environmentId, part.workspace)
      if (!partRoute) {
        return null
      }
      alsoIn.push({
        workspace: part.workspace,
        renames: translateEditorRenames(part.renames, part.workspace, partRoute)
      })
    }
    return { type: 'renameEditorFiles', renames, alsoIn }
  }
  if (command.type === 'moveTabToWorkspace') {
    if (!isSamePairedEnvironment(route.environmentId, command.toWorkspace, drawn)) {
      return null
    }
    const placed = serverPlacement(command, route)
    if (!placed) {
      return null
    }
    if (movesWholeTab(command) && !parseOwnedEditorFileId(command.tabs[0]?.newEntityId ?? '')) {
      return translateWholeTabMove(command, route, placed)
    }
    const tabs: CommandOf<'moveTabToWorkspace'>['tabs'] = []
    for (const entry of command.tabs) {
      const tabId = route.serverTabId(entry.tabId)
      if (!tabId) {
        return null
      }
      // As for a rename: without a record or view the tab keeps the id this window gave it.
      const newEntityId =
        command.file || entry.view
          ? serverEditorIdForWorktree(entry.newEntityId, command.toWorkspace, route.environmentId)
          : entry.newEntityId
      const newTabId =
        entry.newTabId === entry.newEntityId
          ? newEntityId
          : serverEditorIdForWorktree(entry.newTabId, command.toWorkspace, route.environmentId)
      tabs.push({
        tabId,
        newTabId,
        newEntityId,
        ...(entry.view
          ? { view: { ...entry.view, file: serverEditorViewFile(entry.view.file) } }
          : {})
      })
    }
    return {
      type: 'moveTabToWorkspace',
      toWorkspace: command.toWorkspace,
      tabs,
      ...placed,
      ...(command.file ? { file: stripDesktopOwner(command.file) } : {})
    }
  }
  return null
}

type ServerPlacement = Pick<CommandOf<'moveTabToWorkspace'>, 'groupId' | 'afterTabId' | 'splitSide'>

function translateWholeTabMove(
  command: Omit<CommandOf<'moveTabToWorkspace'>, 'workspace'>,
  route: ServerLayoutApplyRoute,
  placed: ServerPlacement
): WindowLayoutCommand | null {
  const tabId = route.serverTabId(command.tabs[0]?.tabId ?? '')
  const tab = route.serverLayout?.()?.tabs.find((entry) => entry.id === tabId)
  return tab && route.movesTabsToWorkspaces
    ? {
        type: 'moveTabToWorkspace',
        toWorkspace: command.toWorkspace,
        tabs: [{ tabId: tab.id, newTabId: tab.id, newEntityId: tab.entityId }],
        ...placed
      }
    : null
}

/** Group ids are the server's own; the tab it lands after is not. Null when the server has yet to hear of that tab. */
function serverPlacement(
  {
    toWorkspace,
    groupId,
    afterTabId,
    splitSide
  }: Omit<CommandOf<'moveTabToWorkspace'>, 'workspace'>,
  route: ServerLayoutApplyRoute
): ServerPlacement | null {
  const after = afterTabId
    ? serverLayoutApplyRoute(route.environmentId, toWorkspace)?.serverTabId(afterTabId)
    : afterTabId
  if (afterTabId && !after) {
    return null
  }
  return {
    ...(groupId ? { groupId } : {}),
    ...(after !== undefined ? { afterTabId: after } : {}),
    ...(splitSide ? { splitSide } : {})
  }
}

/** Translate a server command's result back to desktop IDs, resolving target workspace IDs for moveTabToWorkspace. */
export function desktopResultForServerCommand(
  result: LayoutCommandResult,
  route: ServerLayoutApplyRoute,
  command: WindowLayoutCommand
): LayoutCommandResult {
  if (result.tabId === undefined) {
    return result
  }
  if (command.type === 'moveTabToWorkspace') {
    const toRoute = serverLayoutApplyRoute(route.environmentId, command.toWorkspace)
    return { ...result, tabId: toRoute ? toRoute.desktopTabId(result.tabId) : result.tabId }
  }
  return { ...result, tabId: route.desktopTabId(result.tabId) }
}
