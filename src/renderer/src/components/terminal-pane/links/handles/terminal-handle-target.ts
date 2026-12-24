import type { AppState } from '@/store/types'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type TerminalHandleTarget = {
  worktreeId: string
  tabId: string
  leafId: string | null
  /** The paired host a remote PTY belongs to, when the handle is not local. */
  executionHostId?: ReturnType<typeof toRuntimeExecutionHostId>
}

export type TerminalHandleFocusState = Pick<
  AppState,
  'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'
>

function terminalHandleTarget(
  ptyId: string,
  worktreeId: string,
  tabId: string,
  leafId: string | null
): TerminalHandleTarget {
  const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId?.trim()
  return {
    worktreeId,
    tabId,
    leafId,
    ...(environmentId ? { executionHostId: toRuntimeExecutionHostId(environmentId) } : {})
  }
}

export function findTerminalHandleTarget(
  handle: string,
  state: TerminalHandleFocusState,
  runtimeEnvironmentId?: string | null
): TerminalHandleTarget | null {
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      const layout = state.terminalLayoutsByTabId[tab.id]
      for (const [leafId, ptyId] of Object.entries(layout?.ptyIdsByLeafId ?? {})) {
        if (ptyIdMatchesTerminalHandle(ptyId, handle, runtimeEnvironmentId)) {
          return terminalHandleTarget(ptyId, worktreeId, tab.id, leafId)
        }
      }

      const tabPtyIds = [tab.ptyId, ...(state.ptyIdsByTabId[tab.id] ?? [])].filter(
        (ptyId): ptyId is string => Boolean(ptyId)
      )
      const matchedPtyId = tabPtyIds.find((ptyId) =>
        ptyIdMatchesTerminalHandle(ptyId, handle, runtimeEnvironmentId)
      )
      if (matchedPtyId) {
        return terminalHandleTarget(matchedPtyId, worktreeId, tab.id, layout?.activeLeafId ?? null)
      }
    }
  }
  return null
}

function ptyIdMatchesTerminalHandle(
  ptyId: string,
  handle: string,
  runtimeEnvironmentId?: string | null
): boolean {
  const targetEnvironmentId = runtimeEnvironmentId?.trim() || null
  if (ptyId === handle) {
    return targetEnvironmentId === null
  }
  const remotePty = parseRemoteRuntimePtyId(ptyId)
  if (!remotePty || remotePty.handle !== handle) {
    return false
  }
  const ptyEnvironmentId = remotePty.environmentId?.trim() || null
  if (runtimeEnvironmentId === undefined) {
    return true
  }
  return ptyEnvironmentId === targetEnvironmentId
}
