import { resolve as resolvePath } from 'node:path'
import { resolveFolderWorkspaceSelector } from './folder-workspace-selector'
import { resolveCallerDistroPathSelector } from './wsl-caller-path-selector'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { assertLocalCwdWorktreeSelector } from '../hosts/local-environment-selector'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callerWslFolder, createCwdContainment } from './caller-cwd-containment'
import { readEnclosingWorkspaceCatalog } from './enclosing-workspace-catalog'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CatalogRow } from './workspace-catalog-row'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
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

function buildCurrentWorktreeSelector(cwd: string): string {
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

export async function resolveCurrentWorktreeSelection(
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
): Promise<HostScopedWorktreeSelection> {
  assertLocalCwdWorktreeSelector('current', client)

  // Preserve the repo id: duplicate registrations can make a bare path selector ambiguous.
  const selection = await selectCallerEnclosingWorktree(
    await readEnclosingWorkspaceCatalog(client, cwd),
    cwd,
    getCallerExecutionHostId(),
    client,
    purpose
  )
  if (!selection) {
    try {
      const probeSelector = await resolveMissingGitCurrentProbeSelector(cwd, client)
      await client.call('worktree.show', { worktree: probeSelector })
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'git_not_found') {
        throw error
      }
    }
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

/** Remote commands leave worktree unset to use server-side focus. `unmatchedWslFolder: 'unset'` is for
 * a caller that does not then act on the workspace on screen. */
export async function getBrowserWorktreeSelector(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient,
  { unmatchedWslFolder = 'refuse' }: { unmatchedWslFolder?: 'refuse' | 'unset' } = {}
): Promise<string | undefined> {
  const value = getPresentStringFlag(flags, 'worktree')
  if (value === 'all') {
    return undefined
  }
  if (value) {
    if (value === 'active' || value === 'current') {
      assertLocalCwdWorktreeSelector(value, client)
      return await resolveCurrentWorktreeSelector(cwd, client)
    }
    return await normalizeWorktreeSelectorForCaller(value, cwd, client)
  }
  if (client.isRemote) {
    return undefined
  }
  // The folder reads fall back on their own; a worktree-list failure surfaces rather than retargeting.
  const catalog = await readEnclosingWorkspaceCatalog(client, cwd)
  const hostId = getCallerExecutionHostId()
  const enclosing = await selectCallerEnclosingWorktree(catalog, cwd, hostId, client, 'worktree')
  if (enclosing) {
    return enclosing.selector
  }
  // An Orca terminal or chat knows its workspace; without this an unmanaged cwd lands in the focused one.
  const own = isLaunchedByAnotherRuntime(process.env, client.userDataPath)
    ? undefined
    : getCallerWorkspaceIds().length > 0
      ? selectCallerTerminalWorkspace(catalog, hostId)
      : await selectCallerChatWorkspace(catalog, hostId, client)
  // The floating terminal has no workspace of its own, so it acts on the one on screen.
  if (
    own === undefined &&
    unmatchedWslFolder === 'refuse' &&
    !isFloatingWorkspaceId(process.env.ORCA_WORKTREE_ID) &&
    callerWslFolder(cwd)
  ) {
    // A project that moved to its WSL host is not listed here under its old folder.
    throw new RuntimeClientError(
      'selector_not_found',
      `Orca can't tell which workspace ${cwd} belongs to, so nothing was done. Pass --worktree <selector>.`,
      {
        nextSteps: [
          'If the project now runs on its WSL host, run the command in a terminal of that workspace in Orca.',
          'Browser page commands also take --page <browserPageId>, and terminal commands --terminal <handle>.'
        ]
      }
    )
  }
  return own
}

/** Resolve the deepest registered local Git repo enclosing cwd so subdirectory misses probe that repo directly. */
async function resolveMissingGitCurrentProbeSelector(
  cwd: string,
  client: RuntimeClient
): Promise<string> {
  const reposResponse = await client
    .call<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list')
    .catch(() => null)
  const contains = createCwdContainment(cwd, getCallerExecutionHostId())
  let best: { repo: Repo; keyLength: number } | null = null
  for (const repo of reposResponse?.result.repos ?? []) {
    if (isFolderRepo(repo) || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const key = contains(repo.path, true)
    if (key !== null && (!best || key.length > best.keyLength)) {
      best = { repo, keyLength: key.length }
    }
  }
  return best ? `path:${best.repo.path}` : buildCurrentWorktreeSelector(cwd)
}

/** The caller's WSL folder when no workspace listed here contains it, as after its project moved. */
export async function unlistedCallerWslFolder(
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const folder = callerWslFolder(cwd)
  const listed =
    folder &&
    (await selectCallerEnclosingWorktree(
      await readEnclosingWorkspaceCatalog(client, cwd),
      cwd,
      getCallerExecutionHostId(),
      client,
      'worktree'
    ))
  return listed ? undefined : folder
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
    .call('orchestration.partyLocation', {
      address: `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
    })
    .catch(() => null)
  const location = found?.result.location
  return location?.kind === 'chat' ? location.worktreeId : undefined
}
