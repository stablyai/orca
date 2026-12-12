import {
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  resolveAgentAccountPin,
  type AccountPinTarget,
  type AgentAccountPin,
  type AgentAccountPinAgent
} from '../../../shared/agent-accounts/agent-account-pin'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

export type WorkspaceAccountPinStore = Pick<Store, 'getRepoForHost' | 'peekWorktreeMetaForHost'> &
  Partial<Pick<Store, 'getFolderWorkspace' | 'getSettings'>>

let installed: WorkspaceAccountPinStore | undefined

/** Both the desktop and orcad install their own store, so a pin applies on the host that launches. */
export function installWorkspaceAccountPinStore(store: WorkspaceAccountPinStore | undefined): void {
  installed = store
}

/** A workspace's own account, else its project's; a folder workspace has no project. */
export function workspaceAgentAccountPin(
  agent: AgentAccountPinAgent,
  worktreeId: string | undefined,
  store: WorkspaceAccountPinStore | undefined = installed
): AgentAccountPin | null {
  if (!worktreeId || !store) {
    return null
  }
  // Chats name a folder workspace by its bare id, terminals by its `folder:<id>` key.
  const folder = store.getFolderWorkspace?.(folderIdOfSelector(worktreeId) ?? worktreeId)
  if (folder) {
    return resolveAgentAccountPin(agent, folder, null)
  }
  // Pins drive this host's own launches, so read its rows, not whichever host registered first.
  return resolveAgentAccountPin(
    agent,
    store.peekWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID),
    store.getRepoForHost(getRepoIdFromWorktreeId(worktreeId), LOCAL_EXECUTION_HOST_ID)
  )
}

/** The account id a launch in `target` pins for `agent`, before checking it is saved here. */
export function pinnedAccountIdForLaunch(
  agent: AgentAccountPinAgent,
  target: AccountPinTarget | undefined
): string | null {
  return workspaceAgentAccountPin(agent, target?.worktreeId)?.accountId ?? null
}

/** Adds the spawn's workspace to its selection lane, so each agent's router can find its pin. */
export function withLaunchAccountPin<T extends object>(
  target: T,
  args: { worktreeId?: string }
): T & AccountPinTarget {
  return args.worktreeId ? { ...target, worktreeId: args.worktreeId } : target
}

/** The saved host account (or System default) a workspace runs `agent` on, or null when it follows
 *  the selection: no pin, a removed account, or a WSL one (host launches never run those). */
export function workspaceSavedHostAccountId(
  agent: AgentAccountPinAgent,
  worktreeId: string | undefined,
  store: WorkspaceAccountPinStore | undefined = installed
): string | null {
  const pin = workspaceAgentAccountPin(agent, worktreeId, store)
  const settings = pin ? store?.getSettings?.() : undefined
  if (!pin || !settings) {
    return null
  }
  if (pin.accountId === SYSTEM_DEFAULT_ACCOUNT_PIN) {
    return SYSTEM_DEFAULT_ACCOUNT_PIN
  }
  if (agent === 'claude') {
    const saved = settings.claudeManagedAccounts.find((account) => account.id === pin.accountId)
    return saved && saved.managedAuthRuntime !== 'wsl' ? saved.id : null
  }
  const saved = settings.codexManagedAccounts.find((account) => account.id === pin.accountId)
  const wsl =
    saved?.managedHomeRuntime === 'wsl' ||
    (saved !== undefined && parseWslUncPath(saved.managedHomePath) !== null)
  return saved && !wsl ? saved.id : null
}

/** A pinned workspace's host sessions restart on its own account, so a switch cannot move them.
 *  WSL sessions follow their distro's selection, so they switch as usual. */
export function workspaceRunsOwnAccount(
  provider: string,
  session: { worktreeId?: string; isWsl?: boolean | null; wslDistro?: string | null }
): boolean {
  return (
    (provider === 'claude' || provider === 'codex') &&
    !session.isWsl &&
    !session.wslDistro &&
    workspaceSavedHostAccountId(provider, session.worktreeId) !== null
  )
}
