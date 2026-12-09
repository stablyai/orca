import { resolve as resolvePath } from 'node:path'
import { resolveFolderWorkspaceSelector } from './folder-workspace-selector'
import { resolveCallerDistroPathSelector } from './wsl-caller-path-selector'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { assertLocalCwdWorktreeSelector } from '../hosts/local-environment-selector'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { readEnclosingWorkspaceCatalog } from './enclosing-workspace-catalog'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import type { OrchestrationPartyLocationResult } from '../../shared/orchestration/orchestration-caller-status'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { CatalogRow } from './workspace-catalog-row'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  getCallerExecutionHostId,
  getCallerWorkspaceIds,
  hasEnclosingOwnerTie,
  selectWorktreeCreateCwdContext,
  selectEnclosingWorktreeSelectionOnHost,
  selectCallerTerminalWorkspace,
  selectWorktreeIdOnHost,
  selectorPurpose,
  type WorkspaceSelectionPurpose,
  type HostScopedWorktreeSelection
} from './caller-host-worktree-selection'

export function buildCurrentWorktreeSelector(cwd: string): string {
  return `path:${resolvePath(cwd)}`
}

export function normalizeWorktreeSelector(selector: string, cwd: string): string {
  if (selector === 'active' || selector === 'current') {
    return buildCurrentWorktreeSelector(cwd)
  }
  return selector
}

/** A parent keeps its selector: the runtime's parent resolver classifies it by kind, with parent rules. */
export async function normalizeWorktreeSelectorForCaller(
  selector: string,
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
): Promise<string> {
  const normalized = await resolveCallerDistroPathSelector(
    normalizeWorktreeSelector(selector, cwd),
    cwd,
    client
  )
  return purpose === 'parent' ? normalized : resolveFolderWorkspaceSelector(normalized, client)
}

export async function resolveCurrentWorktreeSelector(
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
): Promise<string> {
  return (await resolveCurrentWorktreeSelection(cwd, client, purpose)).selector
}

/** Resolves the caller's own workspace id from ORCA_AGENT_SESSION_ID when no terminal workspace
 *  env var is set, so equal-depth workspaces sharing the same cwd never hit selector_ambiguous. */
async function resolveCallerChatWorkspaceIds(client: RuntimeClient): Promise<string[]> {
  if (client.isRemote || isLaunchedByAnotherRuntime(process.env, client.userDataPath)) {
    return []
  }
  const sessionId = createChatCallerEvidence(process.env)?.agentSessionId
  if (!sessionId) {
    return []
  }
  const found = await client
    .call<OrchestrationPartyLocationResult>('orchestration.partyLocation', {
      address: `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
    })
    .catch(() => null)
  const location = found?.result.location
  return location?.kind === 'chat' && location.worktreeId ? [location.worktreeId] : []
}

export async function resolveCurrentWorktreeSelection(
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
): Promise<HostScopedWorktreeSelection> {
  assertLocalCwdWorktreeSelector('current', client)

  const envCallerIds = getCallerWorkspaceIds()
  // Run catalog fetch and chat caller lookup in parallel so disambiguation adds zero latency.
  const [catalog, chatCallerIds] = await Promise.all([
    readEnclosingWorkspaceCatalog(client, cwd),
    envCallerIds.length > 0 ? Promise.resolve<string[]>([]) : resolveCallerChatWorkspaceIds(client)
  ])
  // Preserve the repo id: duplicate registrations can make a bare path selector ambiguous.
  const selection = selectEnclosingWorktreeSelectionOnHost(
    catalog,
    cwd,
    getCallerExecutionHostId(),
    envCallerIds.length > 0 ? envCallerIds : chatCallerIds,
    purpose
  )
  if (!selection) {
    throw new RuntimeClientError(
      'selector_not_found',
      `No Orca workspace contains the current directory: ${resolvePath(cwd)}`
    )
  }
  return selection
}

export async function resolveWorktreeCreateCwdContext(
  cwd: string,
  client: RuntimeClient,
  inferRepo: boolean,
  inferParent = true
): Promise<ReturnType<typeof selectWorktreeCreateCwdContext>> {
  assertLocalCwdWorktreeSelector('current', client)
  const catalog = await readEnclosingWorkspaceCatalog(client, cwd)
  return selectWorktreeCreateCwdContext(catalog, cwd, inferRepo, inferParent)
}

export async function getOptionalWorktreeSelector(
  flags: Map<string, string | boolean>,
  name: string,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const value = getOptionalStringFlag(flags, name)
  if (!value) {
    return undefined
  }
  if (value === 'active' || value === 'current') {
    assertLocalCwdWorktreeSelector(value, client)
    return await resolveCurrentWorktreeSelector(cwd, client, selectorPurpose(name))
  }
  return await normalizeWorktreeSelectorForCaller(value, cwd, client, selectorPurpose(name))
}

export async function getRequiredWorktreeSelector(
  flags: Map<string, string | boolean>,
  name: string,
  cwd: string,
  client: RuntimeClient
): Promise<string> {
  const value = getRequiredStringFlag(flags, name)
  if (value === 'active' || value === 'current') {
    assertLocalCwdWorktreeSelector(value, client)
    return await resolveCurrentWorktreeSelector(cwd, client, selectorPurpose(name))
  }
  return await normalizeWorktreeSelectorForCaller(value, cwd, client, selectorPurpose(name))
}

// Remote commands leave worktree unset to use server-side focus.
export async function getBrowserWorktreeSelector(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
): Promise<string | undefined> {
  const value = getOptionalStringFlag(flags, 'worktree')
  if (value === 'all') {
    return undefined
  }
  if (value) {
    if (value === 'active' || value === 'current') {
      assertLocalCwdWorktreeSelector(value, client)
      return await resolveCurrentWorktreeSelector(cwd, client, purpose)
    }
    return await normalizeWorktreeSelectorForCaller(value, cwd, client)
  }
  if (client.isRemote) {
    return undefined
  }
  // The folder reads fall back on their own; a worktree-list failure surfaces rather than retargeting.
  const catalog = await readEnclosingWorkspaceCatalog(client, cwd)
  const hostId = getCallerExecutionHostId()
  const enclosing = await selectCallerEnclosingWorktree(catalog, cwd, hostId, client, purpose)
  if (enclosing || isLaunchedByAnotherRuntime(process.env, client.userDataPath)) {
    return enclosing?.selector
  }
  // An Orca terminal or chat knows its workspace; without this an unmanaged cwd lands in the focused one.
  return getCallerWorkspaceIds().length > 0
    ? selectCallerTerminalWorkspace(catalog, hostId)
    : await selectCallerChatWorkspace(catalog, hostId, client)
}

/** The caller's own workspace settles workspaces sharing cwd; a chat asks the host only on such a tie. */
async function selectCallerEnclosingWorktree(
  catalog: readonly CatalogRow[],
  cwd: string,
  hostId: ExecutionHostId,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose
): Promise<HostScopedWorktreeSelection | undefined> {
  const callerIds = getCallerWorkspaceIds()
  const chatTie =
    callerIds.length === 0 &&
    createChatCallerEvidence(process.env) !== undefined &&
    hasEnclosingOwnerTie(catalog, cwd, hostId)
  const caller = chatTie ? await readCallerChatWorkspaceId(client) : callerIds
  return selectEnclosingWorktreeSelectionOnHost(catalog, cwd, hostId, caller, purpose)
}

async function selectCallerChatWorkspace(
  catalog: readonly CatalogRow[],
  hostId: ExecutionHostId,
  client: RuntimeClient
): Promise<string | undefined> {
  const worktreeId = await readCallerChatWorkspaceId(client)
  if (!worktreeId) {
    return undefined
  }
  // The catalog holds only folders enclosing cwd, so a folder chat's key passes through as a terminal's does.
  return parseWorkspaceKey(worktreeId)?.type === 'folder'
    ? worktreeId
    : selectWorktreeIdOnHost(catalog, worktreeId, hostId)
}

/** A chat's child drops its launching pane's workspace env, so ask the host; anything unresolved is undefined. */
async function readCallerChatWorkspaceId(client: RuntimeClient): Promise<string | undefined> {
  const sessionId = createChatCallerEvidence(process.env)?.agentSessionId
  if (!sessionId) {
    return undefined
  }
  const found = await client
    .call<OrchestrationPartyLocationResult>('orchestration.partyLocation', {
      address: `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
    })
    .catch(() => null)
  const location = found?.result.location
  return location?.kind === 'chat' ? location.worktreeId : undefined
}
