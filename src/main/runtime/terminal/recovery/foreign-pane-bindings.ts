// Restores never attach another workspace's terminal; gone local bindings show sleeping, matching window rules (deferred-session-reattach-choice.ts).

import { isPtySessionIdOwnedByWorktree } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** An SSH id names its connection, never a workspace, so only a local minted id can be foreign. */
export function isPtyIdMintedForAnotherWorkspace(
  ptyId: string,
  worktreeId: string,
  priorWorktreeIds: readonly string[] = []
): boolean {
  return (
    !isRemoteRuntimePtyId(ptyId) &&
    !parseAppSshPtyId(ptyId) &&
    ![worktreeId, ...priorWorktreeIds].some((id) => isPtySessionIdOwnedByWorktree(ptyId, id))
  )
}

export type PaneBinding = { worktreeId: string; tabId: string; leafId: string; ptyId: string }

/** Every pane `session` binds to a terminal minted for another workspace. */
export function panesBoundToAnotherWorkspace(
  session: WorkspaceSessionState,
  priorWorktreeIdsOf: (worktreeId: string) => readonly string[] | undefined = () => undefined
): PaneBinding[] {
  return Object.entries(session.tabsByWorktree ?? {}).flatMap(([worktreeId, rows]) =>
    rows.flatMap((row) =>
      Object.entries(session.terminalLayoutsByTabId?.[row.id]?.ptyIdsByLeafId ?? {}).flatMap(
        ([leafId, ptyId]) =>
          ptyId &&
          isPtyIdMintedForAnotherWorkspace(ptyId, worktreeId, priorWorktreeIdsOf(worktreeId))
            ? [{ worktreeId, tabId: row.id, leafId, ptyId }]
            : []
      )
    )
  )
}

function localBoundPanes(session: WorkspaceSessionState): { paneKey: string; ptyId: string }[] {
  return Object.values(session.tabsByWorktree ?? {}).flatMap((rows) =>
    rows.flatMap((row) =>
      Object.entries(session.terminalLayoutsByTabId?.[row.id]?.ptyIdsByLeafId ?? {}).flatMap(
        ([leafId, ptyId]) =>
          // Relay and paired-server terminals live on another host, whose own census answers.
          ptyId && !isRemoteRuntimePtyId(ptyId) && !parseAppSshPtyId(ptyId)
            ? [{ paneKey: `${row.id}:${leafId}`, ptyId }]
            : []
      )
    )
  )
}

/** Pane keys of the local partition's panes bound to a local terminal `isLive` does not find. */
export function panesBoundToGoneLocalTerminals(
  session: WorkspaceSessionState,
  isLive: (ptyId: string) => boolean
): string[] {
  return localBoundPanes(session)
    .filter(({ ptyId }) => !isLive(ptyId))
    .map(({ paneKey }) => paneKey)
}

/** Pane keys of the local partition's panes bound to a local terminal `isLive` confirms live. */
export function panesBoundToLiveLocalTerminals(
  session: WorkspaceSessionState,
  isLive: (ptyId: string) => boolean
): string[] {
  return localBoundPanes(session)
    .filter(({ ptyId }) => isLive(ptyId))
    .map(({ paneKey }) => paneKey)
}
