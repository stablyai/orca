// Translates the 9 layout.remoteClient.v1 commands from desktop IDs to paired-server IDs.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { getWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  CommandOf,
  EditorFileRename,
  LayoutCommandResult
} from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId,
  reownedDiffEditorFileId
} from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { LayoutEditorFile } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import { desktopEditorEntityId, serverEditorViewFile } from './server-layout-editor-ids'
import { serverLayoutApplyRoute, type ServerLayoutApplyRoute } from './server-layout-apply-routes'
import { isDesktopOwnBrowserTab, type DesktopBrowserPages } from './desktop-own-browser-tab'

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

export type ServerRemoteClientCommand = Extract<
  WindowLayoutCommand,
  { type: (typeof SERVER_REMOTE_CLIENT_LAYOUT_COMMANDS)[number] }
>

const REMOTE_CLIENT_ROUTED: ReadonlySet<string> = new Set(SERVER_REMOTE_CLIENT_LAYOUT_COMMANDS)

// Note: closeTabs/closeEmptyGroup/setGroupRatios from tab windows stay direct-to-server; the window sends only what it draws and S5 prunes on the frame.
const SPLIT_OWNERSHIP_COMMANDS: ReadonlySet<string> = new Set([
  'splitGroup',
  'createEmptyGroup',
  'moveTab',
  'moveTabs'
])

/** Route group splits/moves on a split pure-client paired workspace through desktop main for S6/S7 claim joining and quiesce. */
export function routesSplitCommandThroughDesktopMain(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  supportsRemoteClient: boolean
): boolean {
  if (!supportsRemoteClient || !SPLIT_OWNERSHIP_COMMANDS.has(command.type)) {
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

export type ServerRemoteClientDrawn = DesktopBrowserPages & WorktreeRuntimeOwnerState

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
    const matched = layout.tabs.find(
      (tab) => desktopEditorEntityId(tab.entityId, layout, route.environmentId) === desktopEntityId
    )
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
    newFileId: serverEditorIdForWorktree(rename.newFileId, worktreeId, route.environmentId),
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
  if (serverLayoutApplyRoute(environmentId, targetWorktreeId)?.supportsRemoteClient) {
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
    const moves: CommandOf<'moveTabs'>['moves'] = []
    for (const move of command.moves) {
      const tabId = route.serverTabId(move.tabId)
      if (!tabId) {
        return null
      }
      if (move.afterTabId === undefined || move.afterTabId === null) {
        moves.push({ ...move, tabId })
        continue
      }
      const { afterTabId, ...rest } = move
      const serverAnchor = route.serverTabId(afterTabId)
      moves.push(serverAnchor ? { ...rest, tabId, afterTabId: serverAnchor } : { ...rest, tabId })
    }
    return { ...command, moves }
  }
  if (command.type === 'renameEditorFiles') {
    const renames = translateEditorRenames(command.renames, worktreeId, route)
    if (!command.alsoIn || command.alsoIn.length === 0) {
      return { type: 'renameEditorFiles', renames }
    }
    const alsoIn: NonNullable<CommandOf<'renameEditorFiles'>['alsoIn']> = []
    for (const part of command.alsoIn) {
      const partRoute = serverLayoutApplyRoute(route.environmentId, part.workspace)
      if (!partRoute?.supportsRemoteClient) {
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
    const tabs: CommandOf<'moveTabToWorkspace'>['tabs'] = []
    for (const entry of command.tabs) {
      const tabId = route.serverTabId(entry.tabId)
      if (!tabId) {
        return null
      }
      const newEntityId = serverEditorIdForWorktree(
        entry.newEntityId,
        command.toWorkspace,
        route.environmentId
      )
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
      groupId: command.groupId,
      ...(command.file ? { file: stripDesktopOwner(command.file) } : {})
    }
  }
  return null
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
