import {
  getRepoIdFromWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../../src/shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../../../src/shared/file-access/cross-platform-path'
import {
  PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY,
  WORKSPACE_ON_OTHER_RUNTIME
} from '../../../../src/shared/remote-runtime/protocol/preflight-runtime-capabilities'
import {
  findFolderWorkspaceCandidateRepos,
  resolveFolderWorkspaceHost
} from '../../../../src/shared/folder-workspaces/folder-workspace-execution-host'
import {
  newTabFolderWorkspaceListRead,
  newTabFolderProjectGroupListRead,
  newTabFolderRepoListRead
} from './mobile-new-tab-folder-host-operations'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  newTabSettingsRead,
  requestServerAgentPolicy,
  withServerAgentPolicy
} from './mobile-new-tab-settings-operations'
import { type MobileRuntimeRepoSummary, newTabRepoListRead } from './mobile-runtime-repo-operations'
import {
  preflightDetectAgentsRead,
  preflightDetectRemoteAgentsRead,
  preflightRefreshAgentsRead
} from './mobile-agent-detection-operations'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { isFloatingWorkspaceWorktreeId } from '../floating-workspace'
import {
  buildMobileNewTabAgentOptions,
  type MobileNewTabAgentOption,
  type MobileNewTabAgentSettings
} from './mobile-new-tab-agent-options'
import type { OpenCodeDuplicateInstall } from '../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'

const WORKSPACE_ON_OTHER_RUNTIME_MESSAGE =
  'This workspace runs on another Orca server. Pair that server directly to see its agents.'

export class MobileWorkspaceOnOtherRuntimeError extends Error {
  constructor() {
    super(WORKSPACE_ON_OTHER_RUNTIME_MESSAGE)
    this.name = 'MobileWorkspaceOnOtherRuntimeError'
  }
}

export type MobileAgentLaunchContext = {
  settings: unknown
  detectedAgents: unknown[]
  repo: MobileRuntimeRepoSummary | null
}

export function hostRefusesOtherRuntimeWorkspace(
  hostCapabilities: readonly string[] | null | undefined
): boolean {
  return hostCapabilities?.includes(PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY) === true
}

type MobileAgentLaunchContextArgs = {
  client: RpcClient
  worktreeId: string
  /** Whether the host refuses, rather than answers for, a workspace another runtime owns. */
  hostRefusesOtherRuntime?: boolean
  /** Re-reads the host's login-shell PATH before probing, as desktop's refresh does. */
  refresh?: MobileAgentRefresh
  /** Cached repo.list rows from hostRepoCatalogQuery so session prefetch skips a duplicate repo.list RPC. */
  cachedRepos?: readonly MobileRuntimeRepoSummary[]
  /** Explicit route execution host when known, used to disambiguate colliding repo ids. */
  executionHostId?: ExecutionHostId
}

export type MobileAgentRefresh = {
  /** Runs as the refresh request goes out; reads that fail before it never asked the host to refresh. */
  onSent?: () => void
}

export async function loadMobileAgentLaunchContext(
  args: MobileAgentLaunchContextArgs
): Promise<MobileAgentLaunchContext> {
  const { client, worktreeId } = args
  // Start detection before settings to preserve sender order.
  const detectedAgentsRequest = loadDetectedAgents(client, worktreeId, args)
  const [settingsResponse, detectedAgents, readServerPolicy] = await Promise.all([
    newTabSettingsRead.request(client),
    detectedAgentsRequest,
    requestServerAgentPolicy(client)
  ])
  const readSettings = newTabSettingsRead.interpret(settingsResponse)
  // Interpret after both settle so completion order cannot change which failure the sheet reports.
  const detected = interpretDetectedAgents(detectedAgents)
  return {
    settings: withServerAgentPolicy(readSettings(), readServerPolicy()),
    detectedAgents: detected,
    repo: detectedAgents.repo
  }
}

export async function loadMobileDetectedAgents(
  args: MobileAgentLaunchContextArgs
): Promise<Pick<MobileAgentLaunchContext, 'detectedAgents' | 'repo'>> {
  const detected = await loadDetectedAgents(args.client, args.worktreeId, args)
  return { detectedAgents: interpretDetectedAgents(detected), repo: detected.repo }
}

export function newTabAgentOptionsFrom(
  settings: unknown,
  detectedAgents: unknown[],
  openCodeDuplicate?: OpenCodeDuplicateInstall | null,
  openCodePreferred?: TuiAgent | 'blank' | null
): MobileNewTabAgentOption[] {
  return buildMobileNewTabAgentOptions(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
    settings as MobileNewTabAgentSettings | undefined,
    detectedAgents,
    openCodeDuplicate,
    openCodePreferred
  )
}

type HostProbeOptions = Omit<MobileAgentLaunchContextArgs, 'client' | 'worktreeId'>

type DetectedAgentsReply = {
  reply: RpcResponse
  interpret: (reply: RpcResponse) => unknown[]
  repo: MobileRuntimeRepoSummary | null
}

function resolveMatchingRepo(
  candidates: readonly MobileRuntimeRepoSummary[],
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): MobileRuntimeRepoSummary | null {
  if (candidates.length === 1) {
    return candidates[0]
  }
  if (executionHostId) {
    const byHost = candidates.filter(
      (candidate) => getRepoExecutionHostId(candidate) === executionHostId
    )
    if (byHost.length === 1) {
      return byHost[0]
    }
  }
  const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  if (worktreePath) {
    const normalizedWorktreePath = normalizeRuntimePathForComparison(worktreePath)
    const byPath = candidates.filter(
      (candidate) =>
        typeof candidate.path === 'string' &&
        normalizeRuntimePathForComparison(candidate.path) === normalizedWorktreePath
    )
    if (byPath.length === 1) {
      return byPath[0]
    }
  }
  return null
}

async function loadDetectedAgents(
  client: RpcClient,
  worktreeId: string,
  probe: HostProbeOptions
): Promise<DetectedAgentsReply> {
  // Floating workspaces belong to the paired host and have no repo connection.
  if (isFloatingWorkspaceWorktreeId(worktreeId)) {
    return { ...(await probeHostAgents(client, undefined, probe.refresh)), repo: null }
  }
  if (worktreeId.startsWith('folder:')) {
    return loadFolderDetectedAgents(client, worktreeId, probe)
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const cachedMatch = probe.cachedRepos?.some((candidate) => candidate.id === repoId)
  let repos: readonly MobileRuntimeRepoSummary[]
  if (cachedMatch && probe.cachedRepos) {
    repos = probe.cachedRepos
  } else {
    const repoResponse = await newTabRepoListRead.request(client)
    repos = newTabRepoListRead.interpret(repoResponse)
  }
  const matchingRepos = repos.filter((candidate) => candidate.id === repoId)
  const repo = matchingRepos[0]
  if (!repo) {
    throw new Error('worktree_repo_not_found')
  }
  const runtimeOwned = matchingRepos.map(
    (candidate) => candidate.executionHostId?.startsWith('runtime:') === true
  )
  if (runtimeOwned.includes(true)) {
    // Repo ids can collide across hosts; only a host that refuses other-runtime workspaces can disambiguate them.
    if (!probe.hostRefusesOtherRuntime || !runtimeOwned.includes(false)) {
      throw new MobileWorkspaceOnOtherRuntimeError()
    }
    const nonRuntimeMatches = matchingRepos.filter(
      (candidate) => candidate.executionHostId?.startsWith('runtime:') !== true
    )
    const localRepo = resolveMatchingRepo(nonRuntimeMatches, worktreeId, probe.executionHostId)
    return { ...(await probeHostAgents(client, { worktreeId }, probe.refresh)), repo: localRepo }
  }
  const resolvedRepo = resolveMatchingRepo(matchingRepos, worktreeId, probe.executionHostId)
  const probeRepo = resolvedRepo ?? repo
  const connectionId = probeRepo.connectionId?.trim() || null
  return connectionId
    ? {
        reply: await preflightDetectRemoteAgentsRead.request(client, { connectionId }),
        interpret: preflightDetectRemoteAgentsRead.interpret,
        repo: resolvedRepo
      }
    : {
        // Send workspace identity for WSL/runtime resolution; older hosts ignore it and keep their default.
        ...(await probeHostAgents(client, { worktreeId }, probe.refresh)),
        repo: resolvedRepo
      }
}

// Fall back from refresh to detection only when the host lacks the refresh method.
async function probeHostAgents(
  client: RpcClient,
  params: { worktreeId: string } | undefined,
  refresh: MobileAgentRefresh | undefined
): Promise<Omit<DetectedAgentsReply, 'repo'>> {
  if (refresh) {
    const reply = await preflightRefreshAgentsRead.request(client, params, {
      beforeSend: refresh.onSent
    })
    // Do not repeat work after disconnects or host failures.
    if (reply.ok || !isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
      return { reply, interpret: preflightRefreshAgentsRead.interpret }
    }
  }
  return {
    reply: await (params
      ? preflightDetectAgentsRead.request(client, params)
      : preflightDetectAgentsRead.request(client)),
    interpret: preflightDetectAgentsRead.interpret
  }
}

function interpretDetectedAgents(detected: DetectedAgentsReply): unknown[] {
  try {
    return detected.interpret(detected.reply)
  } catch (error) {
    if (error instanceof Error && error.message === WORKSPACE_ON_OTHER_RUNTIME) {
      throw new MobileWorkspaceOnOtherRuntimeError()
    }
    throw error
  }
}

async function loadFolderDetectedAgents(
  client: RpcClient,
  worktreeId: string,
  probe: HostProbeOptions
): Promise<DetectedAgentsReply> {
  if (probe.hostRefusesOtherRuntime) {
    return { ...(await probeHostAgents(client, { worktreeId }, probe.refresh)), repo: null }
  }
  // Older hosts ignore worktreeId during detection, so resolve their folder catalog first.
  const [folders, groups, repos] = await Promise.all([
    newTabFolderWorkspaceListRead.request(client),
    newTabFolderProjectGroupListRead.request(client),
    newTabFolderRepoListRead.request(client)
  ])
  const catalog = {
    folderWorkspaces: newTabFolderWorkspaceListRead.interpret(folders),
    projectGroups: newTabFolderProjectGroupListRead.interpret(groups),
    repos: newTabFolderRepoListRead.interpret(repos)
  }
  const folderId = worktreeId.slice('folder:'.length)
  const workspaces = catalog.folderWorkspaces.filter((workspace) => workspace.id === folderId)
  if (workspaces.length > 1) {
    throw new Error('worktree_execution_host_unresolved')
  }
  const workspace = workspaces[0]
  const explicitHost = parseExecutionHostId(workspace?.executionHostId)
  const groupsForWorkspace = catalog.projectGroups.filter(
    (entry) => entry.id === workspace?.projectGroupId
  )
  if (!explicitHost && groupsForWorkspace.length > 1) {
    throw new Error('worktree_execution_host_unresolved')
  }
  const group = groupsForWorkspace[0]
  // A legacy host cannot disambiguate another runtime's rows or address its private SSH targets.
  if (
    workspaces.some((entry) => entry.executionHostId?.startsWith('runtime:')) ||
    (!explicitHost &&
      ((!workspace?.connectionId?.trim() && group?.executionHostId?.startsWith('runtime:')) ||
        findFolderWorkspaceCandidateRepos(catalog, folderId).some((repo) =>
          repo.executionHostId?.startsWith('runtime:')
        )))
  ) {
    throw new MobileWorkspaceOnOtherRuntimeError()
  }
  const host = resolveFolderWorkspaceHost(catalog, folderId)
  if (host.kind === 'runtime') {
    throw new MobileWorkspaceOnOtherRuntimeError()
  }
  if (host.kind === 'missing' || host.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  return host.kind === 'ssh'
    ? {
        reply: await preflightDetectRemoteAgentsRead.request(client, {
          connectionId: host.targetId
        }),
        interpret: preflightDetectRemoteAgentsRead.interpret,
        repo: null
      }
    : { ...(await probeHostAgents(client, { worktreeId }, probe.refresh)), repo: null }
}
