import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { requestsCwdOutsideWorkspaceRootForWorkspace } from '../../../../../../shared/shell/launch/terminal-startup-cwd'
import { workspaceKindForWorktreeId } from '../../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import {
  getConnectionIdFromState,
  getRepoConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  getLocalProjectExecutionRuntimeContext,
  getLocalRepoProjectExecutionRuntimeContext
} from '@/runtime/hosts/preflight/local-preflight-context'
import { isNativeChatTranscriptLocalReadable } from '../../../../../../shared/native-chat/transcript/messages/native-chat-transcript-readability'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { readLocalRuntimeCapabilitiesOrUnknown } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { pairedHostClientCapabilities } from '@/runtime/rpc/targets/paired-host-client-capabilities'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import type { ProjectLaunchContext } from '../../../../../../shared/rpc-contract/preflight/preflight-params'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRoutingInput } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { NativeChatLaunchPromptDelivery } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt-delivery'

export type ProspectiveWorkspaceKind = NonNullable<AgentLaunchRoutingInput['workspaceKind']>

/** A launch target may precede its workspace row; create dialogs identify the repo, runtime or host until then. */
export type ProspectiveWorkspace = {
  executionContext?: ProjectLaunchContext['executionContext']
  kind: ProspectiveWorkspaceKind
  repoId?: string
  worktreeId?: string
  /** Qualifies a listed workspace's owner; without a worktree this identifies the future host. */
  executionHostId?: string
  runtimeEnvironmentId?: string | null
}

export type AgentLaunchRouteStore = {
  settings?: AgentLaunchRoutingInput['settings']
  /** Pinned by a route view; absent, routes read host statuses from their owner. */
  hostStatuses?: RuntimeStatuses
  /** Workspace roots distinguish a root cwd from a custom one; place these first so intersection lookups retain full records. */
  worktreesByRepo?: AppState['worktreesByRepo']
  folderWorkspaces?: AppState['folderWorkspaces']
} & Parameters<typeof getExecutionHostIdForWorktree>[0] &
  Parameters<typeof getLocalProjectExecutionRuntimeContext>[0] &
  Parameters<typeof getConnectionIdFromState>[0]

const AGENT_LAUNCH_ROUTE_STATE_KEYS = [
  'settings',
  'worktreesByRepo',
  'folderWorkspaces',
  'repos',
  'detectedWorktreesByRepo',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
  'activeRepoId',
  'projects'
] as const satisfies readonly (keyof AgentLaunchRouteStore & keyof AppState)[]
type AgentLaunchRouteStateKey = (typeof AGENT_LAUNCH_ROUTE_STATE_KEYS)[number]
type AgentLaunchRouteKey = AgentLaunchRouteStateKey | 'hostStatuses'
// Completeness, not just membership: a reader input missing from the list fails to compile.
type AssertNoMissingRouteKey<T extends never> = T
export type AgentLaunchRouteKeysAreComplete = AssertNoMissingRouteKey<
  Exclude<keyof AgentLaunchRouteStore, AgentLaunchRouteKey>
>
export type AgentLaunchRouteView = { [K in AgentLaunchRouteStateKey]: AppState[K] } & {
  hostStatuses: RuntimeStatuses
}

const agentLaunchRouteInputsChanged = (
  state: AppState,
  statuses: RuntimeStatuses,
  previous: AgentLaunchRouteView
): boolean => statuses !== previous.hostStatuses || routeStateKeysChanged(state, previous)

function routeStateKeysChanged(state: AppState, previous: AgentLaunchRouteView): boolean {
  for (const key of AGENT_LAUNCH_ROUTE_STATE_KEYS) {
    if (state[key] !== previous[key]) {
      return true
    }
  }
  return false
}

/** A fresh route view, for render-time readers whose statuses may be a retained view's frozen map. */
export function buildAgentLaunchRouteView(
  state: AppState,
  statuses: RuntimeStatuses
): AgentLaunchRouteView {
  return {
    settings: state.settings,
    hostStatuses: statuses,
    worktreesByRepo: selectWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    repos: state.repos,
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    projectGroups: state.projectGroups,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    activeRepoId: state.activeRepoId,
    projects: state.projects
  }
}

let lastRouteView: AgentLaunchRouteView | undefined
/** The live selectors' shared view, kept while its inputs are unchanged. */
export function selectAgentLaunchRouteView(
  state: AppState,
  statuses: RuntimeStatuses
): AgentLaunchRouteView {
  if (!lastRouteView || agentLaunchRouteInputsChanged(state, statuses, lastRouteView)) {
    lastRouteView = buildAgentLaunchRouteView(state, statuses)
  }
  return lastRouteView
}

export type AgentLaunchRouteArgs = {
  agent: TuiAgent
  /** Invocation preference; host admission can still fall back to Terminal. */
  preferredSurface?: 'chat'
  workspace: ProspectiveWorkspace
  prompt?: string
  promptDelivery?: NativeChatLaunchPromptDelivery
  tuiCustomization?: { cwd?: string | null }
}

export const worktreeLaunchWorkspace = (worktreeId: string): ProspectiveWorkspace => ({
  kind: workspaceKindForWorktreeId(worktreeId),
  worktreeId
})

function resolveExecutionHostId(store: AgentLaunchRouteStore, workspace: ProspectiveWorkspace) {
  if (workspace.worktreeId) {
    return getExecutionHostIdForWorktree(store, workspace.worktreeId)
  }
  if (workspace.runtimeEnvironmentId) {
    return toRuntimeExecutionHostId(workspace.runtimeEnvironmentId)
  }
  return workspace.executionHostId ?? LOCAL_EXECUTION_HOST_ID
}

/** The route store for these statuses; only a retained view's frozen map needs a pinned view. */
export function agentLaunchRouteStoreFor(
  state: AppState,
  statuses: RuntimeStatuses
): AppState | AgentLaunchRouteView {
  // The live map needs no pinned view: routes read the owner's statuses themselves.
  return statuses === readRuntimeStatuses() ? state : buildAgentLaunchRouteView(state, statuses)
}

/** A route input read against the given statuses, so a retained view stays frozen. */
export function buildRouteInputForStatuses(
  state: AppState,
  statuses: RuntimeStatuses,
  args: AgentLaunchRouteArgs
): AgentLaunchRoutingInput {
  return buildAgentLaunchRouteInput(agentLaunchRouteStoreFor(state, statuses), args)
}

/** Host statuses a route reads: the view's pinned snapshot, else the owner's. */
export function routeHostStatuses(store: Pick<AgentLaunchRouteStore, 'hostStatuses'>) {
  return store.hostStatuses ?? readRuntimeStatuses()
}

export function resolveHostCapabilities(
  store: Pick<AgentLaunchRouteStore, 'hostStatuses'>,
  executionHostId: string
): readonly string[] | null {
  return hostCapabilitiesFrom(routeHostStatuses(store), executionHostId)
}

/** A host's verified capabilities read from these statuses; the local host reads its own. */
export function hostCapabilitiesFrom(
  statuses: RuntimeStatuses,
  executionHostId: string
): readonly string[] | null {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime'
    ? (lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, host.environmentId))
        ?.capabilities ?? null)
    : readLocalRuntimeCapabilitiesOrUnknown()
}

function resolveProjectRuntime(
  store: AgentLaunchRouteStore,
  workspace: ProspectiveWorkspace,
  executionHostId: string
): AgentLaunchRoutingInput['projectRuntime'] {
  // Remote hosts choose their own runtime; local Windows/WSL preferences cannot override paired createSupport.
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID || workspace.kind === 'floating') {
    return undefined
  }
  return workspace.worktreeId
    ? getLocalProjectExecutionRuntimeContext(store, workspace.worktreeId)
    : getLocalRepoProjectExecutionRuntimeContext(store, workspace.repoId)
}

function resolveTranscriptIsLocalReadable(
  store: AgentLaunchRouteStore,
  workspace: ProspectiveWorkspace,
  executionHostId: string
): boolean {
  if (workspace.worktreeId) {
    const connectionId = getConnectionIdFromState(store, workspace.worktreeId)
    // Only undefined ownership delegates to the repo during hydration; resolved null authorizes local ownership.
    return isNativeChatTranscriptLocalReadable(
      connectionId === undefined
        ? getRepoConnectionIdFromState(store, workspace.repoId)
        : connectionId
    )
  }
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'ssh' ? isNativeChatTranscriptLocalReadable(host.targetId) : true
}

function hostStructuredAgentsInput(
  store: AgentLaunchRouteStore,
  executionHostId: string
): Pick<AgentLaunchRoutingInput, 'hostStructuredAgents'> {
  const agents = readHostStructuredAgents(executionHostId, routeHostStatuses(store))
  return agents ? { hostStructuredAgents: agents.map((row) => row.agent) } : {}
}

function launchOwnerStore(
  store: AgentLaunchRouteStore,
  workspace: ProspectiveWorkspace
): AgentLaunchRouteStore {
  const host = parseExecutionHostId(workspace.executionHostId)
  return workspace.worktreeId && host
    ? { ...store, activeWorktreeId: workspace.worktreeId, activeWorkspaceExecutionHostId: host.id }
    : store
}

export function resolveAgentLaunchOwner(
  store: AgentLaunchRouteStore,
  workspace: ProspectiveWorkspace
) {
  const host = parseExecutionHostId(workspace.executionHostId)
  const resolved =
    workspace.worktreeId && host
      ? getResolvedExecutionHostIdForWorktree(store, workspace.worktreeId, host.id) === host.id
      : true
  store = launchOwnerStore(store, workspace)
  const owner = !resolved
    ? null
    : workspace.worktreeId
      ? resolveStructuredAgentSessionOwner(store, workspace.worktreeId)
      : undefined
  const executionHostId = owner ?? resolveExecutionHostId(store, workspace)
  return { owner, executionHostId }
}

export function resolveAgentLaunchHost(
  store: AgentLaunchRouteStore,
  workspace: ProspectiveWorkspace
) {
  const { owner, executionHostId } = resolveAgentLaunchOwner(store, workspace)
  return {
    owner,
    executionHostId,
    hostCapabilities: owner === null ? null : resolveHostCapabilities(store, executionHostId)
  }
}

export function buildAgentLaunchRouteInput(
  store: AgentLaunchRouteStore,
  args: AgentLaunchRouteArgs
): AgentLaunchRoutingInput {
  const { agent, workspace, tuiCustomization } = args
  store = launchOwnerStore(store, workspace)
  const { executionHostId, hostCapabilities } = resolveAgentLaunchHost(store, workspace)
  return {
    agent,
    settings: store.settings,
    preferredSurface: args.preferredSurface,
    executionHostId,
    hostCapabilities,
    ...(parseExecutionHostId(executionHostId)?.kind === 'runtime'
      ? { clientCapabilities: pairedHostClientCapabilities() }
      : {}),
    workspaceKind: workspace.kind,
    projectExecutionKind: workspace.executionContext?.kind,
    projectRuntime:
      workspace.executionContext?.kind === 'host'
        ? workspace.executionContext.projectRuntime
        : resolveProjectRuntime(store, workspace, executionHostId),
    promptDelivery: args.promptDelivery,
    launchText: args.prompt,
    nativeChatTranscriptIsLocalReadable: resolveTranscriptIsLocalReadable(
      store,
      workspace,
      executionHostId
    ),
    // Only custom cwd forces a terminal; workspace-root cwd follows the same rule as host agent-launch-mode.ts.
    startsOutsideWorkspaceRoot: tuiCustomization?.cwd?.trim()
      ? requestsCwdOutsideWorkspaceRootForWorkspace({
          workspaceId: workspace.worktreeId,
          requestedCwd: tuiCustomization?.cwd,
          workspacePath: workspace.worktreeId
            ? findFirstIndexedWorktree<Worktree>(
                selectWorktreesByRepo(store) ?? {},
                workspace.worktreeId
              )?.path
            : undefined,
          resolveFolderWorkspacePath: (folderWorkspaceId) =>
            selectFolderWorkspaces(store)?.find((entry) => entry.id === folderWorkspaceId)
              ?.folderPath
        })
      : false,
    ...hostStructuredAgentsInput(store, executionHostId)
  }
}
