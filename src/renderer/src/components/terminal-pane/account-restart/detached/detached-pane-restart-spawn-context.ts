import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import type { AgentAccountRestartStartup } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  getCachedWindowsTerminalCapabilities,
  hasCachedWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

export function getWorkspacePath(state: AppState, worktreeId: string): string | null {
  const parsed = parseWorkspaceKey(worktreeId)
  return parsed?.type === 'folder'
    ? (selectFolderWorkspaces(state).find((workspace) => workspace.id === parsed.folderWorkspaceId)
        ?.folderPath ?? null)
    : (getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId)?.path ?? null)
}

export function buildPaneIdentityEnv(
  state: AppState,
  worktreeId: string,
  tabId: string,
  leafId: string
): Record<string, string> {
  const parsed = parseWorkspaceKey(worktreeId)
  const folderWorkspace =
    parsed?.type === 'folder'
      ? selectFolderWorkspaces(state).find((workspace) => workspace.id === parsed.folderWorkspaceId)
      : null
  return {
    ORCA_WORKSPACE_ID: worktreeId,
    ...(folderWorkspace
      ? {
          ORCA_PROJECT_GROUP_ID: folderWorkspace.projectGroupId,
          ORCA_WORKSPACE_ROOT: folderWorkspace.folderPath
        }
      : {}),
    ORCA_PANE_KEY: makePaneKey(tabId, leafId),
    ORCA_TAB_ID: tabId,
    ORCA_WORKTREE_ID: worktreeId
  }
}

export function reportCodexRestartRefusal(ptyId: string): void {
  useAppStore.getState().dismissCodexRestartNotices([ptyId])
  toast.error(
    translate(
      'terminal.codexRestart.sessionUnverified',
      'Couldn’t restart this Codex conversation on the selected account.'
    )
  )
}

export function spawnWindowAccountReplacement(
  state: AppState,
  tab: TerminalTab,
  leafId: string,
  ptyId: string,
  startup: AgentAccountRestartStartup,
  geometry: {
    cols: number
    rows: number
    terminalKittyKeyboardProtocol?: boolean
    initiallyHidden?: true
  },
  placement?: { kind: 'root' }
) {
  const { worktreeId, shellOverride } = tab
  const cwd = tab.startupCwd ?? getWorkspacePath(state, worktreeId) ?? undefined
  const capabilities = hasCachedWindowsTerminalCapabilities()
    ? getCachedWindowsTerminalCapabilities()
    : null
  const projectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId, undefined, {
    wslAvailable: capabilities?.wslAvailable,
    availableWslDistros: capabilities?.wslDistros ?? null
  })
  return window.api.pty.spawn({
    ...geometry,
    ...(cwd ? { cwd } : {}),
    ...startup,
    env: { ...startup.env, ...buildPaneIdentityEnv(state, worktreeId, tab.id, leafId) },
    worktreeId,
    tabId: tab.id,
    leafId,
    replacesPtyId: ptyId,
    ...(placement ? { placement } : {}),
    ...(shellOverride ? { shellOverride } : {}),
    ...(projectRuntime ? { projectRuntime } : {})
  })
}
