import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  CommandOf,
  LayoutApplyReply,
  LayoutCommand,
  LayoutCommandResult,
  RenameTabsCommand,
  UntitledTab
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { TerminalLeafMoveRequest } from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { LayoutEffects } from '../../../../shared/workspace-layout/commands/workspace-layout-pane-outcomes'
import { movesWholeTab } from '#shared/workspace-layout/commands/workspace-layout-whole-tab-move'
import { renameTabCommandsOf } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { markAgentLaunchesClosedByUser } from '../../../agent-launch/agent-launch-pane-attachment'
import { isWslMoveLayoutCommandRefused } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-move-layout-refusal'
import { isWslMoveWorkspaceSessionFrozen } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { applyWindowPaneMove } from './runtime-layout-pane-move'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Route tab commands to their holding partitions; group trees and browser records use the workspace partition. */
export type WindowLayoutCommand =
  | RenameTabsCommand
  | (LayoutCommand &
      (
        | { tabId: string }
        | { type: 'setGroupRatios' }
        | { type: 'closeTabs'; tabIds: [string] }
        | { browserTabId: string }
        | { type: 'replaceTabContent' }
        | { type: 'moveTabToWorkspace' }
        | { type: 'renameEditorFiles' }
        | { type: 'clearEditorFileUntitled' }
        | { type: 'createEmptyGroup' | 'closeEmptyGroup' }
        | { type: 'moveTabs' }
        | { type: 'setDefaultTabsApplied' | 'applyDefaultTabs' }
      ))

export type LayoutCommandRunOptions = NonNullable<
  Parameters<NonNullable<RuntimeStore['applyLayoutCommand']>>[2]
>

export type RuntimeLayoutApplyRun = Pick<
  LayoutCommandRunOptions,
  'admit' | 'visibility' | 'onApplied' | 'onEffects' | 'durable'
>

/** Main's records that follow a committed command. */
export type WindowLayoutCommandFollowUps = {
  isPaneReplacing?: PaneRestarts['isPaneReplacing']
  pendingPaneMove?: PaneRestarts['pendingPaneMove']
  /** Agent status and orchestration records follow a pane moved to another tab. */
  onPaneMoved?: (move: TerminalLeafMoveRequest) => void
  /** Every pane close main applies is the user's; effects name the terminal it ended. */
  onUserPaneClose?: (
    close: CommandOf<'closePane'>,
    effects: LayoutEffects,
    result: LayoutCommandResult
  ) => void
  /** Someone named a terminal's tab, or reset its name (null); only a tab's sole pane takes it. */
  onTabNamed?: (terminalTabId: string, title: string | null) => void
}

/** Apply to tab holders, routed partition first; workspace commands use its partition. Only main records user closes.
 * Preserve desktop pane-move rules and refuse WSL-move-paused workspaces whose writes would be dropped. */
export async function applyWindowLayoutCommand(
  store: RuntimeStore,
  hostIdsFor: (worktreeId: string, tabId: string | null) => WorkspaceSessionPartitionId[],
  command: WindowLayoutCommand,
  followUps: WindowLayoutCommandFollowUps = {},
  /** Main's live facts in, the command's effects out (never in the reply). */
  run?: LayoutCommandRunOptions
): Promise<LayoutApplyReply> {
  if (command.type === 'renameTabs') {
    return renameTabs(store, hostIdsFor, command, run)
  }
  if (isWslMoveLayoutCommandRefused(command, store)) {
    return { ok: false, code: 'wsl_move_in_progress' }
  }
  if (command.type === 'moveTabToWorkspace') {
    return moveTabToWorkspace(store, hostIdsFor, command, run)
  }
  if (command.type === 'renameEditorFiles' && command.alsoIn) {
    return renameEditorFilesInWorkspaces(store, hostIdsFor, command)
  }
  const routedTabId =
    'tabId' in command
      ? (command.tabId ?? null)
      : command.type === 'closeTabs'
        ? command.tabIds[0]
        : command.type === 'moveTabs'
          ? command.moves[0]!.tabId
          : null
  const hostIds = hostIdsFor(command.workspace, routedTabId)
  // Paired servers keep mirrored layout until they advertise ownership.
  if (!hostIds[0] || parseExecutionHostId(hostIds[0])?.kind === 'runtime') {
    return { ok: false, code: 'host_not_owned' }
  }
  if (!store.applyLayoutCommand) {
    throw new Error('layout_store_unavailable')
  }
  // Legacy relay reattach can leave one tab in two partitions; update every holder.
  const holders = hostIds.filter((hostId) => parseExecutionHostId(hostId)?.kind !== 'runtime')
  if (command.type === 'closeTabs') {
    // Window closes already confirmed/stopped terminals: force removal without killing shared PTYs. Honor pinned-tab and unsaved-draft refusals.
    // Read intent before close removes the record.
    const terminalTabId = terminalIdOf(store, hostIds[0], command.workspace, command.tabIds[0])
    const reply = await store.applyLayoutCommand(
      {
        ...command,
        force:
          command.refusePinned || Boolean(command.dirtyTabIds?.length)
            ? command.force === true
            : true
      },
      holders,
      run
    )
    // Cancel launches only for tabs actually closed; refused pinned tabs still receive theirs.
    if (
      command.recordClose === 'user' &&
      reply.ok &&
      reply.result.closed?.includes(command.tabIds[0])
    ) {
      markAgentLaunchesClosedByUser(command.workspace, { kind: 'tab', tabId: terminalTabId })
    }
    // Missing workspaces have no tab to close; let windows handle this as tab_not_found.
    return reply.ok && reply.result.alreadyClosed
      ? { ok: false, code: 'workspace_not_found' }
      : reply
  }
  if (command.type === 'movePaneToNewTab' || command.type === 'movePaneToTab') {
    if (command.type === 'movePaneToTab') {
      const targets = hostIdsFor(command.workspace, command.targetTabId)
      if (targets.length !== holders.length || targets.some((id) => !holders.includes(id))) {
        return { ok: false, code: 'other_partition' }
      }
    }
    const sourceTabId = terminalIdOf(store, hostIds[0], command.workspace, command.tabId)
    return applyWindowPaneMove(
      store.applyLayoutCommand.bind(store),
      holders,
      sourceTabId,
      command,
      followUps,
      run
    )
  }
  if (command.type !== 'closePane') {
    // Move sleeping records with panes in every holding partition.
    const target = command.type === 'sleep' || command.type === 'wake' ? holders : [hostIds[0]]
    const reply = await (run
      ? store.applyLayoutCommand(command, target, run)
      : store.applyLayoutCommand(command, target))
    if (reply.ok && command.type === 'renameTab' && command.kind === 'custom') {
      const terminalTabId = terminalIdOf(store, hostIds[0], command.workspace, command.tabId)
      followUps.onTabNamed?.(terminalTabId, command.title?.trim() || null)
    }
    return reply
  }
  const { workspace, tabId, leafId } = command
  // Cancel pending launches in user-closed panes, as legacy close did; a close that may be refused cancels none until admitted.
  const cancelLaunches = (): void =>
    markAgentLaunchesClosedByUser(workspace, { kind: 'pane', tabId, leafId })
  const admit = run?.admit
  if (admit) {
    run = {
      ...run,
      admit: (partitions) => {
        const admitted = admit(partitions)
        if (admitted) {
          cancelLaunches()
        }
        return admitted
      }
    }
  } else {
    cancelLaunches()
  }
  const closeCommand = {
    type: 'closePane' as const,
    workspace,
    tabId,
    leafId,
    equalize: command.equalize ?? store.getSettings().terminalEqualizeSplits !== false,
    userPaneClose: true as const
  }
  const { onUserPaneClose } = followUps
  const closeRun = onUserPaneClose
    ? {
        ...run,
        // Retire before the run's own effects start stopping the closed terminal.
        onEffects: (effects: LayoutEffects, result: LayoutCommandResult) => {
          onUserPaneClose(closeCommand, effects, result)
          run?.onEffects?.(effects, result)
        }
      }
    : run
  return closeRun
    ? store.applyLayoutCommand(closeCommand, holders, closeRun)
    : store.applyLayoutCommand(closeCommand, holders)
}

/** Rename in each tab's routed partition in one durable write; untitled reports the same refusal codes as renameTab. */
async function renameTabs(
  store: RuntimeStore,
  hostIdsFor: (worktreeId: string, tabId: string | null) => WorkspaceSessionPartitionId[],
  command: RenameTabsCommand,
  run?: LayoutCommandRunOptions
): Promise<LayoutApplyReply> {
  const untitled: UntitledTab[] = []
  const byHost = new Map<WorkspaceSessionPartitionId, CommandOf<'renameTab'>[]>()
  for (const rename of renameTabCommandsOf(command)) {
    const { workspace, tabId } = rename
    const [hostId] = hostIdsFor(workspace, tabId)
    if (isWslMoveWorkspaceSessionFrozen(workspace)) {
      untitled.push({ workspace, tabId, code: 'wsl_move_in_progress' })
    } else if (!hostId || parseExecutionHostId(hostId)?.kind === 'runtime') {
      untitled.push({ workspace, tabId, code: 'host_not_owned' })
    } else {
      const renames = byHost.get(hostId) ?? []
      renames.push(rename)
      byHost.set(hostId, renames)
    }
  }
  if (byHost.size > 0) {
    if (!store.parts.layoutCommands?.applyTabRenames) {
      throw new Error('layout_store_unavailable')
    }
    const refused = await store.parts.layoutCommands.applyTabRenames(
      [...byHost].map(([hostId, renames]) => ({ hostId, renames })),
      run?.visibility
    )
    untitled.push(
      ...refused.map(({ rename, code }) => ({
        workspace: rename.workspace,
        tabId: rename.tabId,
        code
      }))
    )
  }
  return { ok: true, result: untitled.length > 0 ? { untitled } : {} }
}

/** Move groups within/across holding partitions atomically; window save no longer carries the move. */
async function moveTabToWorkspace(
  store: RuntimeStore,
  hostIdsFor: (worktreeId: string, tabId: string | null) => WorkspaceSessionPartitionId[],
  command: CommandOf<'moveTabToWorkspace'>,
  run?: LayoutCommandRunOptions
): Promise<LayoutApplyReply> {
  const [from] = hostIdsFor(command.workspace, null)
  const [to] = hostIdsFor(command.toWorkspace, null)
  if (
    !from ||
    !to ||
    [from, to].some((hostId) => parseExecutionHostId(hostId)?.kind === 'runtime')
  ) {
    return { ok: false, code: 'host_not_owned' }
  }
  if (from !== to && movesWholeTab(command)) {
    return { ok: false, code: 'other_partition' }
  }
  if (from !== to) {
    if (!store.parts.layoutCommands?.moveTabToWorkspaceAcrossPartitions) {
      throw new Error('layout_store_unavailable')
    }
    return run
      ? store.parts.layoutCommands.moveTabToWorkspaceAcrossPartitions(command, from, to, run)
      : store.parts.layoutCommands.moveTabToWorkspaceAcrossPartitions(command, from, to)
  }
  if (!store.applyLayoutCommand) {
    throw new Error('layout_store_unavailable')
  }
  return run
    ? store.applyLayoutCommand(command, [from], run)
    : store.applyLayoutCommand(command, [from])
}

/** Rename disk-move paths across partitions in one durable write; paired-server ownership refuses the whole operation. */
async function renameEditorFilesInWorkspaces(
  store: RuntimeStore,
  hostIdsFor: (worktreeId: string, tabId: string | null) => WorkspaceSessionPartitionId[],
  command: CommandOf<'renameEditorFiles'>
): Promise<LayoutApplyReply> {
  const parts = [
    { workspace: command.workspace, renames: command.renames },
    ...(command.alsoIn ?? [])
  ]
  if (parts.some((part) => isWslMoveWorkspaceSessionFrozen(part.workspace))) {
    return { ok: false, code: 'wsl_move_in_progress' }
  }
  const batches: {
    hostId: WorkspaceSessionPartitionId
    command: CommandOf<'renameEditorFiles'>
  }[] = []
  for (const part of parts) {
    const [hostId] = hostIdsFor(part.workspace, null)
    if (!hostId || parseExecutionHostId(hostId)?.kind === 'runtime') {
      return { ok: false, code: 'host_not_owned' }
    }
    const batch = batches.find((entry) => entry.hostId === hostId)
    if (batch) {
      batch.command = { ...batch.command, alsoIn: [...(batch.command.alsoIn ?? []), part] }
    } else {
      batches.push({ hostId, command: { type: 'renameEditorFiles', ...part } })
    }
  }
  const [only] = batches
  if (batches.length === 1 && only) {
    if (!store.applyLayoutCommand) {
      throw new Error('layout_store_unavailable')
    }
    return store.applyLayoutCommand(only.command, [only.hostId])
  }
  if (!store.parts.layoutCommands?.applyEditorFileRenamesAcrossPartitions) {
    throw new Error('layout_store_unavailable')
  }
  return store.parts.layoutCommands.applyEditorFileRenamesAcrossPartitions(batches)
}

/** A tab-bar id's terminal id, which a legacy entry's can differ from. */
function terminalIdOf(
  store: RuntimeStore,
  hostId: WorkspaceSessionPartitionId,
  workspace: string,
  tabId: string
): string {
  return (
    store.getWorkspaceSession(hostId).unifiedTabs?.[workspace]?.find((entry) => entry.id === tabId)
      ?.entityId ?? tabId
  )
}
