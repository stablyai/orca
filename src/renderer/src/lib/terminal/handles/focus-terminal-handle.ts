import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  ptyIdMatchesTerminalHandle,
  terminalHandleTarget,
  type TerminalHandleTarget
} from './terminal-handle-target'

type TerminalHandleFocusState = Pick<
  AppState,
  'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'
>

function findTerminalHandleTarget(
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

export function focusRendererTerminalHandle(
  handle: string,
  runtimeEnvironmentId?: string | null,
  sameHostOnly = false
): boolean {
  const store = useAppStore.getState()
  // A handle printed on one host may point at a terminal on another paired host.
  const target =
    findTerminalHandleTarget(handle, store, runtimeEnvironmentId) ??
    (sameHostOnly ? null : findTerminalHandleTarget(handle, store, undefined))
  if (!target) {
    return false
  }

  // A local PTY under a remote twin's selection must leave that twin, not reveal its host.
  const localOwner = findIndexedWorktreeOwnerForHost(
    selectWorktreesByRepo(store),
    target.worktreeId,
    LOCAL_EXECUTION_HOST_ID
  )
  revealWorkspaceSurface(
    store,
    target.worktreeId,
    undefined,
    target.executionHostId ?? (localOwner ? LOCAL_EXECUTION_HOST_ID : undefined)
  )
  store.setActiveTabType('terminal', target.worktreeId)
  if (target.leafId) {
    activateTabAndFocusPane(target.tabId, target.leafId)
  } else {
    store.setActiveTab(target.tabId)
    focusTerminalTabSurface(target.tabId)
  }
  return true
}

export async function focusRuntimeTerminalHandle(
  handle: string,
  runtimeEnvironmentId: string | null,
  signal?: AbortSignal
): Promise<boolean> {
  const target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId)
  const params = { terminal: handle, navigation: 'host' as const }
  const { focus } = await callRuntimeRpc(target, 'terminal.focus', params, { signal })
  return focus.navigated === true
}

/** The answers that prove the terminal is gone; anything else proves nothing about it. */
const TERMINAL_GONE_CODES = new Set([
  'terminal_exited',
  'terminal_gone',
  'terminal_handle_stale',
  'terminal_not_found'
])
/** A host names a missing terminal by code, or by message under runtime_error as its runtime throws. */
export const provesTerminalGone = (error: unknown) =>
  error instanceof RuntimeRpcCallError &&
  (TERMINAL_GONE_CODES.has(error.code) || TERMINAL_GONE_CODES.has(error.message))
