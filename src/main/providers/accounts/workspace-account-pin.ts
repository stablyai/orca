import {
  AGENT_ACCOUNT_PIN_LABELS,
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  agentAccountPinField,
  type AgentAccountPins,
  resolveAgentAccountPin,
  type AccountPinTarget,
  type AgentAccountPin,
  type AgentAccountPinAgent
} from '../../../shared/agent-accounts/agent-account-pin'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import type { FolderHostWorkspace } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import { AGENT_SESSION_FAILURE_COPY } from '../../../shared/agent-session/failures/agent-session-failure-copy'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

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
  // A teammate's person workspace runs in its Home, so it uses the Home's pin.
  const workspaceId = physicalWorkspaceOf(worktreeId)
  // Chats name a folder workspace by its bare id, terminals by its `folder:<id>` key.
  const folder = store.getFolderWorkspace?.(folderIdOfSelector(workspaceId) ?? workspaceId)
  if (folder) {
    return resolveAgentAccountPin(agent, folder, null)
  }
  // Pins drive this host's own launches, so read its rows, not whichever host registered first.
  return resolveAgentAccountPin(
    agent,
    store.peekWorktreeMetaForHost(workspaceId, LOCAL_EXECUTION_HOST_ID),
    store.getRepoForHost(getRepoIdFromWorktreeId(workspaceId), LOCAL_EXECUTION_HOST_ID)
  )
}

/** The account id a launch in `target` pins for `agent`: System default or one `isSaved` here. A
 *  pin to an account since removed refuses, since following the selection would run another login. */
export function pinnedAccountIdForLaunch(
  agent: AgentAccountPinAgent,
  target: AccountPinTarget | undefined,
  isSaved: (accountId: string) => boolean,
  store: WorkspaceAccountPinStore | undefined = installed
): string | null {
  const accountId = workspaceAgentAccountPin(agent, target?.worktreeId, store)?.accountId ?? null
  if (!accountId || accountId === SYSTEM_DEFAULT_ACCOUNT_PIN || isSaved(accountId)) {
    return accountId
  }
  throw pinnedAccountUnavailable(agent)
}

/** A pin to an account removed here, or whose folder is gone, refuses the launch: following the
 *  selection instead would quietly run it on another login. */
export function pinnedAccountUnavailable(agent: AgentAccountPinAgent): AgentSessionPreSpawnError {
  const message = AGENT_SESSION_FAILURE_COPY.pinnedAccountUnavailable.replaceAll(
    '{{agent}}',
    AGENT_ACCOUNT_PIN_LABELS[agent]
  )
  return new AgentSessionPreSpawnError(new Error(message), { reason: 'pinnedAccountUnavailable' })
}

/** Adds the spawn's workspace to its selection lane, so each agent's router can find its pin. */
export function withLaunchAccountPin<T extends object>(
  target: T,
  args: { worktreeId?: string }
): T & AccountPinTarget {
  return args.worktreeId ? { ...target, worktreeId: args.worktreeId } : target
}

type PinnedAccountRuntime = 'host' | 'wsl' | 'removed'

/** Where a workspace's pin runs: a host account (or System default), a WSL one, or a removed one. */
function workspacePinnedAccount(
  agent: AgentAccountPinAgent,
  worktreeId: string | undefined,
  store: WorkspaceAccountPinStore | undefined
): { accountId: string; runtime: PinnedAccountRuntime } | null {
  const pin = workspaceAgentAccountPin(agent, worktreeId, store)
  const settings = pin ? store?.getSettings?.() : undefined
  if (!pin || !settings) {
    return null
  }
  return { accountId: pin.accountId, runtime: pinnedAccountRuntime(agent, pin.accountId, settings) }
}

function pinnedAccountRuntime(
  agent: AgentAccountPinAgent,
  accountId: string,
  settings: NonNullable<ReturnType<NonNullable<WorkspaceAccountPinStore['getSettings']>>>
): PinnedAccountRuntime {
  if (accountId === SYSTEM_DEFAULT_ACCOUNT_PIN) {
    return 'host'
  }
  if (agent === 'claude') {
    const saved = settings.claudeManagedAccounts.find((account) => account.id === accountId)
    return !saved ? 'removed' : saved.managedAuthRuntime === 'wsl' ? 'wsl' : 'host'
  }
  const saved = settings.codexManagedAccounts.find((account) => account.id === accountId)
  const wsl =
    saved?.managedHomeRuntime === 'wsl' ||
    (saved !== undefined && parseWslUncPath(saved.managedHomePath) !== null)
  return !saved ? 'removed' : wsl ? 'wsl' : 'host'
}

type PinUpdates = { claudeAccountId?: string | null; codexAccountId?: string | null }

/** A pin write naming a saved WSL account would be acknowledged and then ignored, since host
 *  launches never run one; refuse it at the write instead. A newly chosen removed account is refused
 *  too; `stored` (the row's current pins, `{}` for a new row) lets a re-sent one through. */
export function assertHostAccountPinUpdates(
  updates: PinUpdates,
  stored?: AgentAccountPins,
  store: WorkspaceAccountPinStore | undefined = installed
): void {
  const settings = store?.getSettings?.()
  // A host without account services (a WSL host) never reads pins, so saving one would be ignored.
  if (!settings && (updates.claudeAccountId || updates.codexAccountId)) {
    throw new InvalidArgumentError('Account pins need account services on this host.')
  }
  for (const agent of ['claude', 'codex'] as const) {
    const field = agentAccountPinField(agent)
    const accountId = updates[field]
    const runtime = settings && accountId ? pinnedAccountRuntime(agent, accountId, settings) : null
    if (runtime === 'wsl') {
      throw new InvalidArgumentError(
        `That ${AGENT_ACCOUNT_PIN_LABELS[agent]} account signs in inside WSL; a workspace can only use one of this computer's own accounts.`
      )
    }
    if (runtime === 'removed' && stored && accountId !== stored[field]) {
      throw new InvalidArgumentError(
        `That ${AGENT_ACCOUNT_PIN_LABELS[agent]} account is no longer saved on this computer; choose another one.`
      )
    }
  }
}

/** SSH sessions run the remote machine's own sign-in, so a pin there would be saved and ignored;
 *  clearing one still works. */
export function assertNoSshAccountPin(
  hostId: ExecutionHostId | null | undefined,
  updates: { claudeAccountId?: string | null; codexAccountId?: string | null }
): void {
  if (hostId?.startsWith('ssh:') && (updates.claudeAccountId || updates.codexAccountId)) {
    throw new InvalidArgumentError(
      "SSH sessions use the remote machine's own sign-in; a workspace can only use one of this computer's own accounts."
    )
  }
}

/** A pin write's check by host: SSH refuses, this computer judges its own, another host its own.
 *  A row with nothing stored yet (`undefined`) holds no pin, so a removed account is refused there too. */
export function assertRepoAccountPinUpdates(
  hostId: ExecutionHostId,
  updates: PinUpdates,
  stored: AgentAccountPins | undefined
): void {
  assertNoSshAccountPin(hostId, updates)
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    assertHostAccountPinUpdates(updates, stored ?? {})
  }
}

/** A folder workspace's pin write, judged against its row as read just before the write. */
export function assertFolderWorkspacePinUpdates(
  workspace: (AgentAccountPins & FolderHostWorkspace) | undefined,
  projectGroups: readonly ProjectGroup[],
  updates: PinUpdates
): void {
  assertNoSshAccountPin(workspace && getFolderWorkspaceHostId(workspace, projectGroups), updates)
  assertHostAccountPinUpdates(updates, workspace ?? {})
}

/** The saved host account (or System default) a workspace runs `agent` on, or null when it follows
 *  the selection: no pin, a removed account, or a WSL one (host launches never run those). */
export function workspaceSavedHostAccountId(
  agent: AgentAccountPinAgent,
  worktreeId: string | undefined,
  store: WorkspaceAccountPinStore | undefined = installed
): string | null {
  const pinned = workspacePinnedAccount(agent, worktreeId, store)
  return pinned?.runtime === 'host' ? pinned.accountId : null
}

/** A pinned workspace's host sessions restart on its own account, so a switch cannot move them; a
 *  pin to a removed account refuses restarts, so a switch must not stop its panes either. WSL
 *  sessions follow their distro's selection, so they switch as usual. */
export function workspaceRunsOwnAccount(
  provider: string,
  session: { worktreeId?: string; isWsl?: boolean | null; wslDistro?: string | null },
  store: WorkspaceAccountPinStore | undefined = installed
): boolean {
  if ((provider !== 'claude' && provider !== 'codex') || session.isWsl || session.wslDistro) {
    return false
  }
  const runtime = workspacePinnedAccount(provider, session.worktreeId, store)?.runtime
  return runtime === 'host' || runtime === 'removed'
}
